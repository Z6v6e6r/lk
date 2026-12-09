import fs from 'node:fs';

const runtime = fs.readFileSync(new URL('../nodered_lk1_hub_nodes/game_expired_checkout_rejoin.js', import.meta.url), 'utf8');

export function patchGameExpiredCheckoutRejoin(source) {
  function replace(before, after) {
    if (source.split(before).length !== 2) throw Error('Game expired checkout rejoin gateway anchor drift');
    source = source.replace(before, () => after);
  }
  const ingress = 'if (ctx.step === "lk1_ingress_operation_find") {';
  replace(ingress, runtime + '\n' + ingress);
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
