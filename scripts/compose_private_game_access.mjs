import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';
import { acceptsGamePatch, exerciseIds, gameDenied, privateAdmission, routeCardAccess } from './lib/privateGameAccess.mjs';

export const baseline = 'c2b6efab4e8c76290f16fad527bd732a271a3498aedc2e5791fd20f1fd9c833f';
export const ids = {
  booking: 'lk_subscription_booking_router_20260804', split: '8f7bd5b482fe9763',
  join: 'e92e68bf3f08a70c', create: 'e656cff36a8cd210', patch: 'organizer_handoff_20260913_patch_check',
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

export function composePrivateGames(bytes) {
  if (sha(bytes) !== baseline) throw Error('Private games source drift');
  const graph = JSON.parse(bytes);
  const { booking, split, join, create, patch } = Object.fromEntries(
    Object.entries(ids).map(([k, id]) => [k, graph.find(n => n.id === id)]));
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
  const exercise = 'if (ctx.step === "exercise") {';
  replace(booking, exercise, exercise + `
  if (msg._gameAccessExercise) {
    const saved = msg._gameAccessExercise;
    delete msg._gameAccessExercise;
    if (msg.error || saved.id !== ctx.exerciseId || !Array.isArray(msg.payload))
      return finishError(ctx, 503, 'Не удалось проверить игру', { code: 'PRIVATE_GAME_ACCESS_UNKNOWN' });
    if (msg.payload.length)
      return finishError(ctx, 409, 'В приватной игре подписка недоступна', { code: 'PRIVATE_GAME_SUBSCRIPTION_UNAVAILABLE' });
    msg.payload = saved.body;
    msg.statusCode = saved.status;
  } else if ((ctx.action === 'book' || (ctx.managedAction === 'JOIN_GAME' && msg._splitCtx?.action === 'join'))
    && msg._splitCtx?.action !== 'create' && !residencyIdentity(ctx)
    && isHttpOk(msg.statusCode) && resolveCategory(unwrapRecord(msg.payload)) === 'open_game') {
    const id = ctx.exerciseId;
    msg._gameAccessExercise = { id, body: msg.payload, status: msg.statusCode };
    msg.payload = [{ gameAccessExercise: String(id).toLowerCase(), 'settings.isPrivate': true },
      { projection: { _id: 1 }, limit: 1, maxTimeMS: 2000, hint: 'lk_private_game_exercise_v1' }];
    const out = []; out[10] = msg; return out;
  }`);
  readBranch(graph, booking, 10, 'lk1_schedule_v1_find', 'lk_game_access_lookup', 'Check private game', 5520);

  const normalize = 'if (record) record.resultRosterSnapshot = write.payload.$set.resultRosterSnapshot;';
  replace(split, normalize, normalize + `
    if (record) {
      record.gameAccessV1 = ctx.openOnly === true ? 'openOnly' : 'standard';
      record.gameAccessExercise = String(ctx.exerciseId).toLowerCase();
    }`);
  create.func = exerciseIds + '\n' + gameDenied + '\n' + routeCardAccess + '\nreturn routeCardAccess(msg, () => {\n' + create.func + '\n});';
  readBranch(graph, create, 7, 'lk_subscription_booking_find_20260804',
    'lk_game_access_operation', 'Verify organizer subscription', 5620);
  if (new Set(graph.map(n => n.id)).size !== graph.length) throw Error('Game access ID collision');
  return graph;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { workspace, sourcePath } = verifyWorkspace(process.argv[2]);
  const graph = composePrivateGames(readFileSync(sourcePath));
  const data = JSON.stringify(graph);
  writeFileSync(path.join(workspace, 'private-games.candidate.json'), data, { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify({ baseline, candidate: sha(data), gateway: sha(graph.find(n => n.id === ids.booking).func), count: graph.length }));
}
