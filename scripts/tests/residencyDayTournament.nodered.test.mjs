import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  composeResidencyDayPrepare, composeResidencyDayRouter, composeResidencyDayTournament,
} from '../patch_nodered_residency_day_tournament.mjs';

const exercise = { id: 'exercise', direction: { id: 7291 }, type: { id: 839 } };
const context = {
  caller: 'http', action: 'book', exerciseId: exercise.id, clientSubscriptionId: 'instance',
  operationId: 'operation', authHeader: 'caller-auth', expectedResidency7291AmountMinor: 0,
};
const url = 'https://cup.example/api/tournaments/exercise/residency-7291';
const fixture = `
const ctx = msg.context;
const isHttpOk = status => status >= 200 && status < 300;
const toStr = String;
const resolveCategory = () => 'tournament';
const managedExternalEventTypeId = item => 'viva:direction:' + item?.direction?.id + ':type:' + item?.type?.id;
const residencyIdentity = () => msg.owned !== false;
const unwrapRecord = value => value;
const tournamentAdmissionUrl = () => 'https://cup.example/api/tournaments/exercise/subscription-admission';
const tournamentOwnerUrl = { URL };
const env = { get: key => key === 'TOURNAMENT_OWNER_INTEGRATION_TOKEN' ? 'i'.repeat(32) : msg.enabled ? 'true' : 'false' };
const finishError = (_, status, message, details) => ({ status, details });
const lk1Stop = (_, code) => ({ status: 202, code });
const prepareManagedHttp = (_, step, method, url, body, headers) => ({ step, method, url, body, headers });
const responseHeaders = () => ({});
const OUTPUT_FINAL = 4;
const emit = output => ({ output, payload: msg.payload });
if (ctx.step==='residency_context') { return { legacyContext: true }; }
if (ctx.step === "exercise") { return { legacy: true }; }
`;

const route = new Function('msg', composeResidencyDayRouter(fixture));
const initial = (input = {}) => ({ context: { ...context, step: 'exercise', ...input }, enabled: true,
  statusCode: 200, payload: exercise });
const linked = { operationId: context.operationId, exerciseId: exercise.id, clientSubscriptionId: context.clientSubscriptionId,
  bookingId: 'booking', transactionId: 'transaction', amountMinor: 0 };
const returned = (reply = {}, expected = 0) => ({
  context: { ...context, step: 'residency_7291_checkout', residency7291Url: url, expectedResidency7291AmountMinor: expected },
  url, responseUrl: url, method: 'POST', followRedirects: false, maxRedirects: 0, statusCode: 200,
  payload: { ...linked, state: 'CONFIRMED', ...reply },
});

test('only an exact server-resolved target and owned Residency may dispatch the agreed amount', () => {
  const result = route(initial());
  assert.equal(result.url, url);
  assert.equal(result.method, 'POST');
  assert.equal(result.headers.Authorization, 'caller-auth');
  assert.deepEqual(result.body, { operationId: 'operation', clientSubscriptionId: 'instance', expectedAmountMinor: 0 });
  assert.equal(route(initial({ expectedResidency7291AmountMinor: 79000 })).body.expectedAmountMinor, 79000);
  for (const invalid of [-1, "0", 1_000_001, undefined]) {
    assert.equal(route(initial({ expectedResidency7291AmountMinor: invalid })).details.code, 'RESIDENCY_7291_QUOTE_CHANGED');
  }
  assert.equal(route({ ...initial(), enabled: false }).status, 503);
  assert.equal(route({ ...initial(), owned: false }).details.code, 'RESIDENCY_7291_TARGET_UNVERIFIED');
  assert.equal(route({ ...initial(), statusCode: 404 }).details.code, 'RESIDENCY_7291_TARGET_UNVERIFIED');
});

test('other directions, other exercise types and other callers stay on their original path', () => {
  const unrelated = initial({ expectedResidency7291AmountMinor: undefined });
  for (const payload of [
    { ...exercise, direction: { id: 5278 } },
    { ...exercise, type: { id: 2572 } },
    { ...exercise, direction: undefined, title: 'День резидента' },
    { ...exercise, id: 'wrong' },
  ]) {
    assert.deepEqual(route({ ...unrelated, payload }), { legacy: true });
    assert.equal(route({ ...initial(), payload }).status, 409);
  }
  assert.deepEqual(route({ ...unrelated, owned: false }), { legacy: true });
  assert.deepEqual(route({ ...unrelated, context: { ...unrelated.context, caller: 'split' } }), { legacy: true });
  assert.deepEqual(route({ context: { step: 'residency_context' } }), { legacyContext: true });
});

test('a checkout and its replay must bind operation, actor-owned instance, exercise, origin and exact amount', () => {
  const included = route(returned()).payload;
  assert.equal(included.paid, true);
  assert.equal(included.residency7291Settlement, true);
  assert.equal(included.toPayMinor, 0);
  assert.equal(included.subscriptionVisitCount, 0);
  assert.equal(included.paymentUrl, null);
  const paymentUrl = 'https://payments.example/original';
  const payable = route(returned({ state: 'PAYMENT_REQUIRED', amountMinor: 79000, paymentUrl }, 79000)).payload;
  assert.equal(payable.paid, false);
  assert.equal(payable.toPayMinor, 79000);
  assert.equal(payable.paymentUrl, paymentUrl);
  const settled = route(returned({ amountMinor: 79000 }, 79000)).payload;
  assert.equal(settled.paid, true);
  assert.equal(settled.toPayMinor, 79000);
  assert.equal(settled.residency7291Settlement, true);
  const paymentUrlWithCredentials = new URL(paymentUrl);
  paymentUrlWithCredentials.username = 'fixture';
  for (const invalid of [
    returned({ amountMinor: 79000 }),
    returned({ clientSubscriptionId: 'other' }),
    returned({ operationId: 'other' }),
    returned({ exerciseId: 'other' }),
    returned({ paymentUrl }),
    returned({ state: 'PAYMENT_REQUIRED', amountMinor: 79000, paymentUrl: paymentUrlWithCredentials.href }, 79000),
    { ...returned(), responseUrl: 'https://different.example' },
    { ...returned(), followRedirects: true },
  ]) assert.equal(route(invalid).status, 202);
  assert.deepEqual(route({ ...returned(), statusCode: 409, payload: { code: 'RESIDENCY_7291_QUOTE_CHANGED' } }),
    { status: 409, details: { code: 'RESIDENCY_7291_QUOTE_CHANGED' } });
});

test('preparation carries the additive amount without changing old request fields', () => {
  const before = `return {
  ...(body.expectedTournamentDiscount !== undefined ? { expectedTournamentDiscount: body.expectedTournamentDiscount } : {}),
};`;
  const prepare = new Function('body', composeResidencyDayPrepare(before));
  assert.deepEqual(prepare({}), {});
  assert.deepEqual(prepare({ expectedResidency7291AmountMinor: 0 }), { expectedResidency7291AmountMinor: 0 });
  assert.deepEqual(prepare({ expectedTournamentDiscount: { amount: 100 } }), { expectedTournamentDiscount: { amount: 100 } });
  assert.throws(() => composeResidencyDayTournament([{ id: 'lk_subscription_booking_router_20260804', type: 'function', func: fixture }]), /PREIMAGE_DRIFT/);
});

test('the exact 147 snapshot composition changes only the two expected function bodies', {
  skip: !process.env.LK1_RESIDENT_DAY_PREIMAGE,
}, () => {
  const original = JSON.parse(readFileSync(process.env.LK1_RESIDENT_DAY_PREIMAGE, 'utf8'));
  const { candidate, changes } = composeResidencyDayTournament(original);
  assert.equal(changes.length, 2);
  assert.equal(candidate.length, original.length);
  assert.equal(candidate.filter((node, i) => node === original[i]).length, original.length - 2);
  for (const change of changes) {
    const before = original.find(node => node.id === change.id);
    const after = candidate.find(node => node.id === change.id);
    assert.deepEqual({ ...after, func: before.func }, before);
  }
});
