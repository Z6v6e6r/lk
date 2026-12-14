// Offline only. Keep the historical paid-join installer immutable. Compose
// admission on the already upgraded graph, including Residency and leave limits.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { buildExactGraphContract, validateReviewedFlowContract } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { visitLifecycleRuntimeSource } from './subscriptionVisitRuntimeSource.mjs';
import { withSplitSeat } from './legacySplitReserveSource.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const read = (name, dir = 'games') => readFileSync(new URL('../nodered_' + dir + '_nodes/fn_' + name + '.js', import.meta.url), 'utf8');
function index(source, marker) {
  const pos = source.indexOf(marker);
  if (pos < 0 || pos !== source.lastIndexOf(marker)) throw Error('Expected one anchor: ' + marker);
  return pos;
}
function part(source, start, end) {
  const from = index(source, start);
  const to = source.indexOf(end, from + start.length);
  if (to < 0) throw Error('Missing end anchor: ' + end);
  return source.slice(from, to);
}
function insert(source, before, extra) {
  const at = index(source, before);
  return source.slice(0, at) + extra + source.slice(at);
}
function swap(source, before, after) {
  const at = index(source, before);
  return source.slice(0, at) + after + source.slice(at + before.length);
}

function prepare(source) {
  const reviewed = read('split_join_prepare');
  const body = 'const body = msg._splitJoinBody &&';
  let text = insert(source, body, part(reviewed, '// The old LK1 wheel', body));
  text = swap(text, '  action: "join",', '  action: "join",\n  ...(quarterRange ? { quarterRange } : {}),');
  text = swap(text, 'const DEFAULT_PAYMENT_DEADLINE_MINUTES = 10;', 'const DEFAULT_PAYMENT_DEADLINE_MINUTES = 20;');
  return withSplitSeat(text, 'prepare');
}
function router(source) {
  const reviewed = read('split_router');
  let text = swap(source, 'const endUserRequest = (ctx, path) => {', 'const endUserRequest = (ctx, path, base = END_USER_API) => {');
  text = swap(text, 'msg.url = `${END_USER_API}${path}`;', 'msg.url = `${base}${path}`;');
  const start = 'const buildBookingRequest = (ctx) => {';
  text = swap(text, start, part(reviewed, start, '  const bookingPaymentType = resolveBookingPaymentType(ctx);'));
  const token = 'if (ctx.step === "token") {';
  text = insert(text, token, part(reviewed, 'if (ctx.step === "quarter_profile" ||', token));
  const proofStart = 'if (ctx.step === "confirm_transaction_lookup") {';
  const proof = part(text, proofStart, 'if (ctx.step === "legacy_pricing_booking") {');
  const verified = part(read('split_router'), proofStart, 'if (ctx.step === "legacy_pricing_booking") {');
  text = swap(text, proof, verified);
  return withSplitSeat(text, 'router');
}
function gateway(source) {
  const reviewed = read('subscription_booking_router', 'subscription_booking');
  for (const mark of ['isNodeRedHttpsCheckout', 'isValidDateKey', 'residencyNewPurchaseWindow', 'lk1_profile_continue']) {
    if (!source.includes(mark)) throw Error('Missing existing gateway feature ' + mark);
  }
  const continuation = '  if (ctx.caller === "split_create_readonly_preflight") {';
  const position = source.indexOf(continuation, index(source, 'if (ctx.step === "lk1_profile_continue") {'));
  if (position < 0) throw Error('Missing HUB continuation');
  const extra = part(reviewed, '  // The composed HUB has already', '  if (ctx.caller === "split_create_preflight") {');
  const resume = 'if (ctx.step === "managed_join_owner_recovery_find") {';
  const visit = readFileSync(new URL('./legacyMixedVisit.js',import.meta.url), 'utf8');
  return 'if (msg._legacyPaymentConfirmTrusted && msg._splitCtx?.cardProof) {\n' +
    visitLifecycleRuntimeSource() + visit + '\n}\n' + insert(source.slice(0, position) + extra + source.slice(position), resume,
    part(reviewed, 'if (ctx.step === "quarter_rating") {', resume));
}
function patch(source) {
  return insert(source, '    const projection = createGamePrivateProjection();',
    part(read('patch'), '    // Generic edits must never supply', '    const projection = createGamePrivateProjection();'));
}
function projection(source) {
  const start = 'const phoneNorm = normPhone(projection.player.phoneE164);';
  const end = 'const snapshot = isObj(game.resultRosterSnapshot)';
  return swap(source, part(source, start, end), part(read('legacy_roster_projection_build'), 'const actorRevisions =', end));
}

function canonical(source) {
  const marker = '    verifiedAt: evidence.verifiedAt,';
  return swap(source, marker, marker + `
    ...(evidence.paidAt ? { paidAt: evidence.paidAt } : {}),
    ...(evidence.visit ? { visit: evidence.visit } : {}),`);
}
const transforms = {
  legacy_payment_confirm_canonical_prepare_20260816: canonical,
  e0d7883bc1a9fa8c: patch,
  e92e68bf3f08a70c: prepare,
  '8f7bd5b482fe9763': router,
  lk_subscription_booking_router_20260804: gateway,
  lk_subscription_booking_finalize_20260804: source => withSplitSeat(source, 'finalize'),
  legacy_roster_bridge_prepare_20260816: () => read('legacy_roster_bridge_prepare'),
  legacy_roster_bridge_response_20260816: source => {
    const marker = 'const projection = isObj(payload?.projection)';
    return source.slice(0, index(source, marker))
      + read('legacy_roster_bridge_response').slice(index(read('legacy_roster_bridge_response'), 'if (msg._legacyRosterBridge?.command === "MY_ROSTER")'));
  },
  legacy_roster_bridge_build_20260816: projection,
};
const expected = {
  "e0d7883bc1a9fa8c": "b1f29244c40739646c2bc3278dc708675808bd8b6207b00fbb6b3c37ff2314ce",
  "e92e68bf3f08a70c": "b8834ac8b5c82ff68b8ce175bb21d036bf124dbbee84d3e5a9d13835ca36dcea",
  "8f7bd5b482fe9763": "3ae6dbae664907047a8519613700f0ba4128b634e906dde546777d8a232a7271",
  "legacy_roster_bridge_prepare_20260816": "25bd5903fd1170aa021958480d97631c755c5123e451838f1f86ac4c81f8d2a8",
  "legacy_roster_bridge_response_20260816": "2c345547685ad8ab780fce0dfe6609f2bb8ef2819b3e9a49084c1c7059482cca",
  "legacy_roster_bridge_build_20260816": "241ff83675b955e59c2adb77e30e39957d3d47a797e1466e01f176497a400c34",
  "lk_subscription_booking_router_20260804": "e1358e77c5930bdd1c04b9c3f0175110f3a00d8b66c0675b7840a57616927e67",
  "lk_subscription_booking_finalize_20260804": "20aea14773a14f7a79a60a09b6966491407c4b285e6efb77e76fff5cd2428df5",
  "legacy_payment_confirm_canonical_prepare_20260816": "bc86b6a7a2fe2749dd845fada0072c0c35981fb33e9045545290a5f25c701df1"
};
export function composeGameQuarterRelease(liveBytes) {
  if (hash(liveBytes) !== '445bcbee7ff883190789dabad826336c1309eb626abdd93dff5ccb7a470c079c') throw Error('LK1 graph drift');
  const graph = JSON.parse(liveBytes);
  const allowedChanges = [];
  for (const [id, transform] of Object.entries(transforms)) {
    const node = graph.find(n => n.id === id);
    if (node?.type !== 'function') throw Error('Missing function ' + id);
    node.func = transform(node.func);
    new Function('msg', 'global', 'flow', 'node', 'env', node.func);
    if (hash(node.func) !== expected[id]) throw Error('Candidate drift: ' + id);
    allowedChanges.push({ id, fields: ['func'] });
  }
  const candidateBytes = Buffer.from(JSON.stringify(graph, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'lk1-quarter-reserve-20261214', allowedChanges });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}
