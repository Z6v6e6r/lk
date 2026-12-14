import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import test from 'node:test';
import { gameSchedulePaymentSource } from '../lib/gameSchedulePaymentSource.mjs';

const read = name => readFileSync(new URL('../nodered_games_nodes/' + name, import.meta.url), 'utf8');
const env = { get: key => key === 'PADLHUB_PLATFORM_TENANT_KEY' ? 'test' : undefined };
const cache = new Map([['vivacrm_access_token', 'fixture'], ['vivacrm_token_expires_at', Date.now() + 300000]]);
function run(node, msg) {
  const name = 'fn_' + node + '.js';
  const handler = new Function('msg', 'global', 'env', gameSchedulePaymentSource(name, read(name)));
  return handler(msg, cache, env);
}

const paymentRef = 'fixture-ref';
const transactionId = 'fixture-payment';
function draft(payMode) {
  const payment = { paymentRef, amount: 375, paymentMethod: 'WIDGET', bookingIds: ['booking'], paid: false };
  const metadata = { paymentRef, schedulePaymentVersion: 1, source: 'games_widget', bookingIds: ['booking'] };
  if (payMode === 'self') {
    payment.transactionId = transactionId;
    metadata.scheduleTransactionBound = true;
  } else {
    metadata.source = 'games_split_widget';
    metadata.splitPayment = { enabled: true, payments: [
      { role: 'ORGANIZER', transactionId, clientId: 'player', bookingId: 'booking', paymentRef, amount: 375 },
    ] };
  }
  return { id: 'fixture-game', tenantKey: 'test', revision: 1, updatedAt: new Date().toISOString(),
    organizer: { id: 'player' }, status: 'PAYMENT_PENDING', payment, settings: { payMode }, metadata,
    booking: { exerciseId: 'exercise', bookingIds: ['booking'] } };
}
const lookup = row => run('game_payment_confirm_router', { payload: [row],
  _gamePaymentConfirmCtx: { step: 'draft_lookup', paymentRef } });
const transaction = { id: transactionId, bookingIds: ['booking'], exerciseId: 'exercise',
  clientId: 'player', status: 'PAID', toPay: 37500, currency: 'RUB' };

test('all schedule candidate functions reject source drift', () => {
  for (const leaf of ['create', 'patch', 'list_normalize', 'get_by_id_resp', 'game_payment_confirm_router', 'game_confirm_write_ack']) {
    const file = 'fn_' + leaf + '.js';
    assert.throws(() => gameSchedulePaymentSource(file, read(file) + ' '), /hash mismatch/);
    new Function('msg', 'global', 'env', gameSchedulePaymentSource(file, read(file)));
  }
});

for (const mode of ['self', 'split']) {
  test(mode + ' requires a successful provider read, matching evidence and a claim', () => {
    const first = lookup(draft(mode))[0];
    assert.equal(first.method, 'GET');
    for (const change of [{ error: {} }, { statusCode: undefined }, { statusCode: 500 },
      ...[{ status: 'FAILED' }, { clientId: 'other' }, { bookingIds: [] }, { toPay: 1 },
        { currency: 'USD' }, { exerciseId: 'other' }].map(delta => ({ payload: { ...transaction, ...delta } }))]) {
      const out = run('game_payment_confirm_router', { ...structuredClone(first), payload: transaction, statusCode: 200, ...change });
      assert.equal(out[1], null);
      assert.equal(out[4], null);
      assert.ok(out[2].statusCode >= 400);
    }
    const result = run('game_payment_confirm_router', { ...first, statusCode: 200, payload: transaction });
    assert.equal(result[1], null);
    assert.equal(result[4]._gamePaymentConfirmCtx.step, 'claim_write');
  });

  test(mode + ' pending draft rejects generic payment, status and metadata replacements', () => {
    for (const payload of [{ status: 'PAID' }, { payment: { paid: true } }, { metadata: {} }]) {
      const out = run('patch', { req: { params: { gameId: 'fixture-game' } }, payload, _organizerGuardSnapshot: { privateGame: draft(mode) } });
      assert.equal(out[0], null);
      assert.equal(out[1].payload.code, 'GAME_PAYMENT_CONFIRM_REQUIRED');
    }
  });
}
test('SELF rejects ambiguous evidence and keeps the lookup id out of public cards', () => {
  const row = draft('self');
  for (const update of [{ tenantKey: 'other' }, { payment: { ...row.payment, amount: 0 } },
    { metadata: { ...row.metadata, splitPayment: {} } }, { payment: { ...row.payment, transactionId: '../other' } }]) {
    assert.equal(lookup({ ...row, ...update })[2].statusCode, 409);
  }
  assert.equal(run('get_by_id_resp', { payload: [row] })[0].payload.payment.transactionId, undefined);
  const list = run('list_normalize', { payload: [row], _lkPaymentRef: paymentRef, _lkIncludePast: true })[0];
  assert.equal(list.payload.games[0].payment.transactionId, undefined);
});
