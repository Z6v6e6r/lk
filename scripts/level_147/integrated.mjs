import { readFileSync } from 'node:fs';
import { composeLevelLk1Routes } from '../compose_level_lk1_routes.mjs';
import { applyNewYearTournament } from '../lib/newYearTournamentOneTime.mjs';
import { patchSplitCreateReplayGateway } from '../patch_nodered_split_create_replay.mjs';
import { patchGroupTrainingReadback } from '../patch_nodered_group_training_readback.mjs';
import { sha256 } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { checked, gateway, once, orbit, serialize, stock } from './compose.mjs';
import { bindPadelDay } from './padelDaySource.mjs';

export const installed = '250d63a1337b7c155c277cad6580f8c57527473c4fb47ad1201ea35cbb79f494';
const preview = 'lk_subscription_price_preview_20260908_router';
const split = '8f7bd5b482fe9763';
const local = 'lk_level_group_local_v1_router';
const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const orderedLast = ['in', 'read', 'out'].map(k => 'level_game_stop_join_result_' + k + '_v1');

// Reconstruct the two production changes from source before touching the LEVEL
// router. This check covers all other nodes, including both callback branches.
function current(source, managed) {
  const start = source.indexOf('// Native, zero-money subscription cancellation.');
  const end = source.indexOf('// lk1Free* pure protocol');
  checked(source.slice(start, end).trim(), '37bf36eec16d7894ca57cbd39ba7130aaf0eff28f0f0eec9dda2a08eeb40b343');
  const protocol = read('lib/lk1FreeCancellation.mjs').replace(/^export /gm, '').trim();
  const replay = '    if (ctx.levelManaged) return levelManagedTrainingReplayStart(operation);\n';
  source = applyNewYearTournament(source.slice(0, start) + protocol + '\n\n' + source.slice(end), 'booking');
  source = patchSplitCreateReplayGateway(managed ? once(source, replay + '    // Split join', '    // Split join') : source);
  const marker = '    // Split join/create only:';
  return managed ? once(source, marker, replay + marker) : source;
}

function patchGame(nodes, stop) {
  const router = nodes.get(split);
  const court = nodes.get('lk_whole_court_checkout_router_20261122');
  if (!stop) court.func = once(court.func, 'const wholeCourtStopped = () => false;',
    "const wholeCourtStopped = () => env.get('LK_GAME_LEVEL_STOP_NEW') === 'true';");
  if (!stop) {
    const response = 'const paidJoinResponse = ';
    const end = 'const paidJoinActorMatches = ';
    const helper = read('nodered_split_join_recovery_nodes/checkout.js');
    const valid = 'const paidJoinCheckoutValid = ';
    const filter = 'const paidJoinOwnedFilter = ';
    const validator = s => s.slice(s.indexOf(valid), s.indexOf(filter));
    router.func = once(router.func, validator(router.func), validator(helper));
    const part = s => s.slice(s.indexOf(response), s.indexOf(end));
    router.func = once(router.func, part(router.func), part(helper));
    const call = 'paidJoinResponse(ctx.paidJoinCheckout)';
    if (router.func.split(call).length !== 3) throw Error('PAID_JOIN_DRIFT');
    router.func = router.func.replaceAll(call, 'paidJoinResponse(ctx)');
  }
  for (const id of [split, 'lk_level_game_preview_v1_router']) {
    const n = nodes.get(id);
    const signature = 'function levelGameD04Result(result, request, startedAt, now) {';
    n.func = once(n.func, signature, signature + "\n  if (result?.mode !== levelGameMode().toUpperCase()) return null;");
  }
  const enabled = "env.get('LK_GAME_LEVEL_STOP_NEW') !== 'true'";
  const admission = 'function levelGameSplitGate(ctx, resume) {';
  if (!stop && router.func.includes(admission)) {
    router.func = once(router.func, admission, admission + "\n  if (!(" + enabled + ")) return levelGameSplitFailure();");
  }
  for (const id of [split, gateway]) {
    const node = nodes.get(id);
    const anchor = "return target !== null && proof?.resume === 'create'";
    if (node.func.includes(anchor)) node.func = once(node.func, anchor,
      'return ' + enabled + ' && proof?.mode === levelGameMode().toUpperCase() && ' + anchor.slice(7));
  }
  if (!stop) {
    router.func = once(router.func, "return proof?.resume === 'join'",
      "return " + enabled + " && proof?.mode === levelGameMode().toUpperCase() && proof?.resume === 'join'");
    router.func = once(router.func, "ctx.levelGameProof = { resume: 'join',",
      "ctx.levelGameProof = { resume: 'join', mode: levelGameMode().toUpperCase(),");
    router.func = once(router.func, 'ctx.levelGameProof = { resume: read.resume,',
      'ctx.levelGameProof = { resume: read.resume, mode: response.mode,');
  }
}

// Old clients can only finish legacy guard mutations. The old Mongo predicate
// explicitly excludes every operation belonging to the new authenticated owner.
function preserveLegacy(nodes, live) {
  const prefix = 'pd5245_mutation_';
  const ids = ['prepare', 'adapt', 'mongo', 'response'].map(s => prefix + s);
  const fork = id => ids.includes(id) ? 'level_' + id : id;
  for (const id of ids) {
    const n = nodes.get(id);
    nodes.set(fork(id), { ...n, id: fork(id), y: n.y + 160, wires: n.wires.map(row => row.map(fork)) });
    nodes.set(id, { ...live.get(id) });
  }
  const legacy = nodes.get(ids[0]);
  legacy.func = once(legacy.func, 'msg.query = { guardId, idempotencyKey,',
    'msg.query = { guardId, idempotencyKey, checkoutOwner: { $exists: false },');
  legacy.func = "if (msg.payload?.checkoutOwner === 'LK1_GROUP_V1') return [null, null, msg];\n" + legacy.func;
  legacy.outputs = 3;
  legacy.wires = [...legacy.wires, [fork(ids[0])]];
}

function patchTraining(nodes, stop) {
  const paused = stop ? 'true' : "env.get('LK_TRAINING_LEVEL_STOP_NEW') === 'true'";
  const guard = nodes.get('pd5245_profile_resolve');
  guard.func = once(guard.func, 'if (original !== null || ' + stop + ')',
    "if (original !== null || " + paused + " || env.get('LK_PADEL_DAY_LEVEL_ENABLED') !== 'true')");
  for (const id of [local, 'lk_trial_group_20261002_router']) {
    const node = nodes.get(id);
    const insert = 'function levelGroupCheckoutInsert(ctx) {';
    const block = id === local ? paused + " || levelGroupMode() !== 'enforce'" : paused;
    node.func = once(node.func, insert, insert + "\n  if (" + block + ") return trialFinish(409, 'LEVEL_GROUP_CHECKOUT_DISABLED');");
    const post = "  ctx.step = 'checkout_post';";
    const atDispatch = id === local ? block + " || (ctx.padelDayGuardId && env.get('LK_PADEL_DAY_LEVEL_ENABLED') !== 'true')" : block;
    node.func = once(node.func, post, '  if (' + atDispatch + ') return trialCheckoutPending();\n' + post);
    const tid = 'const transactionId = msg.payload?.id ?? msg.payload?.transactionId;';
    node.func = once(node.func, tid, 'if (msg.payload?.id != null && msg.payload?.transactionId != null'
      + ' && msg.payload.id !== msg.payload.transactionId) return trialCheckoutPending();\n  ' + tid);
  }
  const localRouter = nodes.get(local);
  localRouter.func = once(localRouter.func, "if (ctx.padelDayGuardId || target?.directionId === 5245",
    "if (ctx.padelDayGuardId && env.get('LK_PADEL_DAY_LEVEL_ENABLED') !== 'true') return trialCheckoutPending();\n  if (ctx.padelDayGuardId || target?.directionId === 5245");
  const router = nodes.get(gateway);
  if (!stop) {
    const signed = nodes.get('lk_level_cup_training_verify');
    signed.func = once(signed.func, 'const stopped = false;', 'const stopped = ' + paused + ';');
    router.func = once(router.func, 'const levelManagedStopped = false;', 'const levelManagedStopped = ' + paused + ';');
  }
  const marker = '  if (!newEffect) return null;';
  router.func = once(router.func, marker, marker + "\n  if ((" + paused + ") && (ctx.category === 'group_training'"
    + " || ctx.levelGroupTarget?.category === 'group_training' || ctx.lk1?.target?.category === 'GROUP_TRAINING'))"
    + " return ctx.step === 'booking_create' ? levelGroupManagedDispatchPending(ctx) : levelGroupManagedFailure(ctx);");
}

// Use the very same stop handlers for a GAME-only pause. In the shared
// gateway import only the JOIN / CREATE fences, never TRAINING's STOP flag.
function gamePause(nodes, stopParent) {
  const stopped = new Map(composeLevelLk1Routes(stopParent, 'stop').candidate.map(n => [n.id, n]));
  const paused = "env.get('LK_GAME_LEVEL_STOP_NEW') === 'true'";
  for (const id of orderedLast) {
    if (nodes.has(id) || !stopped.has(id)) throw Error('LEVEL_ORIGINAL_READER_DRIFT');
    nodes.set(id, stopped.get(id));
  }
  for (const id of ['a17820b033171104', 'e92e68bf3f08a70c',
    ...['prepare', 'build', 'response'].map(k => 'legacy_roster_bridge_' + k + '_20260816')]) {
    const n = nodes.get(id);
    const hold = stopped.get(id);
    if (JSON.stringify(n.wires) !== JSON.stringify(hold.wires)) throw Error('LEVEL_PAUSE_WIRE_DRIFT');
    n.func = `if (${paused}) {\n${hold.func}\n} else {\n${n.func}\n}`;
  }
  function before(id, start, end, wrap = true) {
    const source = stopped.get(id).func;
    const a = source.indexOf(start), b = source.indexOf(end, a);
    if (a < 0 || b <= a) throw Error('LEVEL_PAUSE_SOURCE_DRIFT');
    const body = source.slice(a, b);
    const n = nodes.get(id);
    n.func = once(n.func, end, (wrap ? `if (${paused}) {\n${body}\n}\n` : body) + end);
  }
  before(split, 'if (msg._splitCtx?.action === "join" || String(msg._splitCtx?.step',
    'const ctx = msg._splitCtx && typeof msg._splitCtx');
  before('lk_subscription_booking_prepare_20260804', 'if (managedJoinV2 || body.lk2LegacyJoin === true)',
    'msg._subscriptionBooking = {\n  caller: "http",');
  before('lk_subscription_booking_finalize_20260804', 'if (msg._levelGameStopJoinHeld === true)',
    'const splitCreateEndDate = (ctx) => {', false);
  before(gateway, 'const levelStopHubReply = (value) => {', '// Only an explicit DIRECTION response', false);
  const router = nodes.get(gateway);
  router.func = once(router.func, 'const stoppedJoin = msg._subscriptionBooking;',
    `if (${paused}) {\nconst stoppedJoin = msg._subscriptionBooking;`);
  router.func = once(router.func, '// Only an explicit DIRECTION response', '}\n// Only an explicit DIRECTION response');
  before(gateway, 'if (ctx?.caller === "http" && ctx.action === "book" && ctx.category === "open_game"',
    "if (index === OUTPUT_MONGO_INSERT && ctx?.levelManaged && ctx.step === 'operation_insert'");
}

export function integratedGraph(live, previous, parent, phase, stopParent) {
  checked(live, installed);
  const before = JSON.parse(checked(previous, stock));
  const deployed = new Map(JSON.parse(live).map(n => [n.id, n]));
  const original = new Map(before.map(n => [n.id, n]));
  original.get(gateway).func = current(original.get(gateway).func, false);
  original.get(preview).func = applyNewYearTournament(original.get(preview).func, 'preview');
  checked(serialize(before), installed);
  const { candidate } = composeLevelLk1Routes(parent, phase);
  const nodes = new Map(candidate.map(n => [n.id, n]));
  const stop = phase === 'stop';
  nodes.set(preview, deployed.get(preview));
  const router = nodes.get(gateway);
  router.func = orbit(patchGroupTrainingReadback(current(router.func, true)));
  bindPadelDay(nodes, once, stop);
  preserveLegacy(nodes, deployed);
  patchGame(nodes, stop);
  patchTraining(nodes, stop);
  if (!stop) gamePause(nodes, stopParent);
  if (stop) for (const id of orderedLast) {
    const node = nodes.get(id);
    if (!node) throw Error('LEVEL_STOP_MISSING');
    nodes.delete(id);
    nodes.set(id, node);
  }
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  for (const n of nodes.values()) {
    if (n.wires?.flat().some(id => !nodes.has(id))) throw Error('LEVEL_WIRE_MISSING');
    if (n.type === 'function' && n.func !== deployed.get(n.id)?.func)
      new AsyncFunction('msg', 'env', 'global', 'flow', 'node', ...(n.libs ?? []).map(lib => lib.var), n.func);
  }
  const bytes = serialize([...nodes.values()]);
  return { bytes, flow: sha256(bytes), gateway: sha256(router.func), count: nodes.size };
}
