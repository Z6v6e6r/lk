import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';
import { acknowledgeCard, acceptsGamePatch, exerciseIds, gameDenied, privateAdmission, routeCardAccess } from './lib/privateGameAccess.mjs';

export const baseline = '90e56a223e9d6b75a00d90e672910c5db55228b620a919ebddfe4e28e58b72a7';
export const ids = {
  booking: 'lk_subscription_booking_router_20260804', split: '8f7bd5b482fe9763',
  join: 'e92e68bf3f08a70c', create: 'e656cff36a8cd210', patch: 'organizer_handoff_20260913_patch_check',
  receipt: 'ecp60_confirm_receipt_game_gate',
};
const sha = data => createHash('sha256').update(data).digest('hex');
function replace(node, anchor, text) {
  if (node.func.split(anchor).length !== 2) throw Error('Game access anchor drift ' + node.id);
  node.func = node.func.replace(anchor, () => text);
}
function readBranch(graph, node, count, template, id, label, y) {
  if (node.outputs !== count || node.wires.length !== count) throw Error('Unexpected ports');
  node.outputs++;
  node.wires.push([id]);
  const source = graph.find(n => n.id === template);
  if (source.operation !== 'find' || source.output !== 'toArray' || source.z !== node.z) throw Error('Lookup drift');
  graph.push({ ...source, id, name: label, x: 1860, y, wires: [[node.id]] },
    { type: 'catch', z: node.z, id: id + '_error', name: label + ' failed', scope: [id],
      uncaught: false, x: 1860, y: y + 40, wires: [[node.id]] });
}

// This package is a complete graph. Cross-tab links are resolved against
// that graph, never silently dropped or considered safe because they are old.
export function validatePrivateGameGraph(before, graph) {
  const members = new Set(graph.map(n => n.id));
  const added = ['lk_game_access_lookup','lk_game_access_lookup_error','lk_game_access_save_error',
    'lk_game_access_operation','lk_game_access_operation_error'];
  if (members.size !== graph.length || graph.length !== before.length + added.length
    || !added.every((id,i) => graph[before.length+i].id === id)) throw Error('Game access graph membership drift');
  for (const n of graph) {
    const targets = [...(n.wires ?? []).flat(), ...(n.links ?? []),
      ...(n.type === 'catch' && Array.isArray(n.scope) ? n.scope : [])];
    if (targets.some(id => !members.has(id))) throw Error('Game access unresolved target ' + n.id);
  }
  for (const [i,old] of before.entries()) {
    const n = graph[i];
    const expected = { ...old };
    if (Object.values(ids).includes(old.id)) {
      if (typeof n.func !== 'string' || n.func === old.func) throw Error('Missing game access change');
      expected.func = n.func;
    }
    const lookup = old.id === ids.booking ? 'lk_game_access_lookup'
      : old.id === ids.create ? 'lk_game_access_operation' : null;
    if (lookup) {
      expected.wires = [...old.wires, [lookup]];
      expected.outputs++;
    }
    if (old.id === '5eaf4c087c0cc668') expected.wires = [[ids.create]];
    if (JSON.stringify(expected) !== JSON.stringify(n)) throw Error('Unexpected game access graph change ' + old.id);
  }
  for (const n of graph.slice(before.length)) {
    const parent = n.id.startsWith('lk_game_access_lookup') ? ids.booking : ids.create;
    const target = n.id === 'lk_game_access_save_error' ? '5eaf4c087c0cc668' : n.id.replace(/_error$/, '');
    const collection = parent === ids.booking ? 'lk_games' : 'lk_subscription_daily_booking_ops';
    if (n.z !== graph.find(g => g.id === parent).z || JSON.stringify(n.wires) !== JSON.stringify([[parent]])
      || (n.id.endsWith('_error') ? n.type !== 'catch' || n.scope?.length !== 1 || n.scope[0] !== target
        : n.type !== 'mongodb4' || n.operation !== 'find' || n.output !== 'toArray' || n.collection !== collection))
      throw Error('Unexpected game access branch ' + n.id);
  }
}

export function composePrivateGames(bytes) {
  if (sha(bytes) !== baseline) throw Error('Private games source drift');
  const graph = JSON.parse(bytes);
  const { booking, split, join, create, patch, receipt } = Object.fromEntries(
    Object.entries(ids).map(([k, id]) => [k, graph.find(n => n.id === id)]));
  // Only the stored card can authorize a late exercise binding. Keep the
  // original lookup/receipt identity and commit the binding in the same CAS.
  const projection = '"payment.paymentRef": 1, "metadata.paymentRef": 1';
  replace(receipt, projection, projection + ', gameAccessV1: 1, gameAccessExercise: 1, "settings.isPrivate": 1, "settings.payMode": 1, "booking.bookingIds": 1, "organizer.id": 1');
  const claim = 'return claim(row._id);';
  replace(receipt, claim, `if (row.gameAccessV1 && !msg._scheduleReceipt) {
    const filter = context.business[0], record = context.business[1].$set;
    filter.gameAccessV1 = row.gameAccessV1;
    filter.gameAccessExercise = previous(row, 'gameAccessExercise');
    filter['settings.isPrivate'] = previous(row.settings, 'isPrivate');
    if (row.gameAccessV1 === 'standard' && !Object.hasOwn(row, 'gameAccessExercise')) {
      const ids = (${exerciseIds})(record);
      const seats = row.booking?.bookingIds, incoming = record.booking?.bookingIds;
      if (row.settings?.payMode !== 'self' || record.settings?.payMode !== 'self'
        || !row.organizer?.id || row.organizer.id !== record.organizer?.id
        || !Array.isArray(seats) || !seats.length || !Array.isArray(incoming)
        || seats.length !== incoming.length || !seats.every(id => typeof id === 'string' && id && incoming.includes(id))
        || ids.length !== 1 || !ids[0]) return reply(409, 'LK_CONFIRM_TARGET_UNVERIFIED');
      filter['booking.bookingIds'] = seats;
      filter['organizer.id'] = row.organizer.id;
      filter['settings.payMode'] = 'self';
      record.gameAccessExercise = ids[0];
    }
  }
  ` + claim);
  const protect = 'if (game.membershipMutation) return fail();';
  replace(patch, protect, protect + `
if (!(${acceptsGamePatch})(game, body, ${exerciseIds}))
  return [null, (${gameDenied})(msg)];`);
  const gameKey = 'gameId: toStr(msg._splitJoinGameId),';
  replace(join, gameKey, gameKey + `
  privateJoinRestricted: Boolean(game.gameAccessV1 && game.settings?.isPrivate === true),`);

  // The gateway runs after operation replay and server-owned product resolution.
  // Both the advisory and actual passes must precede any reservation/provider writes.
  const resolved = "if (ctx.action !== 'release' && identityBound(ctx)";
  replace(booking, resolved, `if (identityBound(ctx) && msg._splitCtx) {
    const resident = residencyIdentity(ctx);
    const reason = (${privateAdmission})(ctx, msg._splitCtx, msg.req?.body, resident);
    if (reason) return finishError(ctx, 409, reason === 'GAME_VISIBILITY_REQUIRED'
      ? 'Обновите страницу и выберите доступность игры.'
      : 'В приватной игре подписка недоступна. Выберите разовую оплату.', { code: reason });
    if (msg._splitCtx.action === 'create' && !resident) msg._splitCtx.openOnly = true;
  }
  ` + resolved);
  // The indexed lookup covers legacy and HUB writes, including reclaims.
  // Record the exercise as soon as it is bound and both keys at confirmation.
  const mutation = 'const prepareMongoUpdate = (ctx, step, query, update) => {';
  replace(booking, mutation, mutation + `
  if (msg._splitCtx?.openOnly === true && ctx.managedAction === 'CREATE_GAME'
    && ['lk1_create_booking_bound','operation_accept','operation_confirm'].includes(step)) {
    const exercise = ctx.exerciseId;
    if (!exercise || typeof exercise !== 'string' || exercise.startsWith('preflight:'))
      return finishError(ctx, 503, 'Не удалось подтвердить игру', { code: 'PRIVATE_GAME_ACCESS_UNKNOWN' });
    const keys = ['exercise:' + exercise.toLowerCase()];
    const booking = ctx.confirmedBookingId || update.$set?.upstreamBookingId;
    if (booking) keys.push('booking:' + String(booking).toLowerCase());
    update.$set.gameAccessKeys = keys;
  }`);

  // The generic booking endpoint has no split game attached. Resolve the
  // canonical game for an existing exercise, never a caller's visibility.
  // LK1 commits admission before persisting its policy decision and claiming
  // a daily visit. Never invalidate that claim with a generic FAILED state.
  // Non-LK1 joins can still refuse at exercise_recheck via their release path.
  const checkVisibility = `
  if (msg._gameAccessExercise) {
    const saved = msg._gameAccessExercise;
    delete msg._gameAccessExercise;
    const unknown = msg.error || saved.id !== ctx.exerciseId || saved.step !== ctx.step || !Array.isArray(msg.payload);
    if (unknown || msg.payload.length) {
      const status = unknown ? 503 : 409;
      const code = unknown ? 'PRIVATE_GAME_ACCESS_UNKNOWN' : 'PRIVATE_GAME_SUBSCRIPTION_UNAVAILABLE';
      const reason = unknown ? 'Не удалось проверить игру' : 'В приватной игре подписка недоступна';
      if (ctx.step === 'exercise_recheck' && ctx.operationKey) {
        delete msg.error;
        return prepareFailedUpdate(ctx, status, reason, code);
      }
      return finishError(ctx, status, reason, { code });
    }
    msg.payload = saved.body;
    msg.statusCode = saved.status;
  } else if ((ctx.action === 'book' || (ctx.managedAction === 'JOIN_GAME' && msg._splitCtx?.action === 'join'))
    && msg._splitCtx?.action !== 'create' && ctx.managedAction !== 'CREATE_GAME' && !residencyIdentity(ctx)
    && (ctx.step === 'lk1_policy_decision'
      ? ctx.lk1?.target?.category === 'GAME' && msg._managedSubscriptionPolicyDecision?.eligible === true
      : !(ctx.step === 'exercise_recheck' && (ctx.lk1 || ctx.lk1DailyVisitOwned))
        && isHttpOk(msg.statusCode) && resolveCategory(unwrapRecord(msg.payload)) === 'open_game')) {
    const id = ctx.exerciseId;
    msg._gameAccessExercise = { id, step: ctx.step, body: msg.payload, status: msg.statusCode };
    msg.payload = [{ gameAccessExercise: String(id).toLowerCase(), 'settings.isPrivate': true },
      { projection: { _id: 1 }, limit: 1, maxTimeMS: 2000, hint: 'lk_private_game_exercise_v1' }];
    const out = []; out[10] = msg; return out;
  }`;
  for (const phase of ['exercise','lk1_policy_decision','exercise_recheck']) {
    const anchor = 'if (ctx.step === "' + phase + '") {';
    const suffix = phase === 'exercise_recheck' ? '\n  if (residencyIdentity(ctx)) {' : '';
    replace(booking, anchor + suffix, anchor + checkVisibility + suffix);
  }
  readBranch(graph, booking, 10, 'lk1_schedule_v1_find', 'lk_game_access_lookup', 'Check private game', 5520);

  const normalize = 'if (record) record.resultRosterSnapshot = write.payload.$set.resultRosterSnapshot;';
  replace(split, normalize, normalize + `
    if (record) {
      record.gameAccessV1 = ctx.openOnly === true ? 'openOnly' : 'standard';
      record.gameAccessExercise = String(ctx.exerciseId).toLowerCase();
    }`);
  // Legacy saves used to fan out success and autojoin before Mongo confirmed
  // its conditional upsert. Only this endpoint owns the existing update node.
  const save = graph.find(n => n.id === '5eaf4c087c0cc668');
  if (save.operation !== 'updateOne' || save.collection !== 'lk_games' || save.z !== create.z
    || JSON.stringify(save.wires) !== '[[]]') throw Error('Legacy game writer drift');
  save.wires[0].push(create.id);
  graph.push({ type: 'catch', z: create.z, id: 'lk_game_access_save_error', name: 'Game save failed',
    scope: [save.id], uncaught: false, x: 1860, y: 5720, wires: [[create.id]] });
  create.func = exerciseIds + '\n' + gameDenied + '\n' + routeCardAccess + '\n' + acknowledgeCard
    + '\nreturn acknowledgeCard(msg, () => routeCardAccess(msg, () => {\n' + create.func + '\n}));';
  readBranch(graph, create, 7, 'lk_subscription_booking_find_20260804',
    'lk_game_access_operation', 'Verify organizer subscription', 5620);
  validatePrivateGameGraph(JSON.parse(bytes), graph);
  return graph;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { workspace, sourcePath } = verifyWorkspace(process.argv[2]);
  const graph = composePrivateGames(readFileSync(sourcePath));
  const data = JSON.stringify(graph);
  writeFileSync(path.join(workspace, 'private-games.candidate.json'), data, { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify({ baseline, candidate: sha(data), gateway: sha(graph.find(n => n.id === ids.booking).func), count: graph.length }));
}
