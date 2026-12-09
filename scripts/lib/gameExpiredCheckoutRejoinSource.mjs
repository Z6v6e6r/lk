import fs from 'node:fs';
import { createHash } from 'node:crypto';

const ingress = 'if (ctx.step === "lk1_ingress_operation_find") {';
const installedRuntimeStart = 'const lk1GameExpiredCheckoutCandidate =';
const installedRuntimeSha = '41d0c0d5f0e7f38d1f71d45d0af06c0a2094476ccc30a3e4d1803b60c9a9d8b6';
const runtime = fs.readFileSync(new URL('../nodered_lk1_hub_nodes/game_expired_checkout_rejoin.js', import.meta.url), 'utf8');

function checkoutRuntime(leaveOutput) {
  if (leaveOutput === 7) return runtime;
  if (leaveOutput !== 8 || runtime.split('return emit(7);').length !== 2) {
    throw Error('Expired checkout leave reader output mismatch');
  }
  return runtime.replace('return emit(7);', 'return emit(8);');
}

export function patchGameExpiredCheckoutRejoin(source, leaveOutput = 7) {
  function replace(before, after) {
    if (source.split(before).length !== 2) throw Error('Game expired checkout rejoin gateway anchor drift');
    source = source.replace(before, () => after);
  }
  replace(ingress, checkoutRuntime(leaveOutput) + '\n' + ingress);
  replace('if (!nextOperationId || !lk1ReleasedWithoutPayment(operation)) {',
    'if (!nextOperationId || !lk1GameMayRejoin(operation)) {\n'
    + '        if (nextOperationId) {\n'
    + '          const reconciliation = lk1StartGameExpiredCheckout(ctx, operation);\n'
    + '          if (reconciliation) return reconciliation;\n'
    + '        }');
  replace('|| !lk1ReleasedWithoutPayment(msg.payload[0])) {', '|| !lk1GameMayRejoin(msg.payload[0])) {');
  replace('bookingId: previous.releaseBookingId, releasedAt: previous.releasedAt',
    'bookingId: lk1GameRejoinBookingId(previous), releasedAt: previous.releasedAt');
  return source;
}

export function replaceInstalledGameExpiredCheckoutRejoin(source, leaveOutput) {
  const start = source.indexOf(installedRuntimeStart);
  const end = source.indexOf(ingress);
  if (start < 0 || end <= start || source.split(installedRuntimeStart).length !== 2
    || source.split(ingress).length !== 2
    || createHash('sha256').update(source.slice(start, end)).digest('hex') !== installedRuntimeSha) {
    throw Error('Installed expired checkout recovery preimage drift');
  }
  return source.slice(0, start) + checkoutRuntime(leaveOutput) + '\n' + source.slice(end);
}
