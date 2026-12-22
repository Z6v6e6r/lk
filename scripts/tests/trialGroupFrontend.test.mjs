import { resolveSubscriptionCategoryDailyLimitCategoryFromEvent } from "../../src/utils/subscriptionCategoryDailyLimit.ts";
import { isKidsAcademyTraining } from "../../src/utils/kidsTrainingSubscriptions.ts";
import { oneTimeTournamentDirection } from "../../src/utils/tournamentSubscriptionDiscount.ts";
import { isSpanishTrainingExercise } from "../lib/spanishTrainingExclusion.mjs";
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { isTrialGroupExercise } from '../lib/trialGroupEligibility.mjs';

const read = relative => fs.readFileSync(new URL(relative, import.meta.url), 'utf8');
const module = ts.transpileModule(read('../../src/utils/trialGroupTraining.ts'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const helpers = new Function('exports', module + '\nreturn exports;')({});
const source = ts.createSourceFile('api.ts', read('../../src/utils/tournamentSignupApi.ts'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const entry = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'apiCreateTournamentVivaTransaction');
const compiled = ts.transpileModule(entry.getText(source).replace(/^export /, ''), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
async function invoke(params, response = { error: { status: 503, message: 'Fixture unavailable' }, status: 503 }, enabled = true) {
  const calls = []; let closed = false;
  const dependencies = { ...helpers, isSpanishTrainingExercise, oneTimeTournamentDirection, isKidsAcademyTraining,
    resolveSubscriptionCategoryDailyLimitCategoryFromEvent,
    PHAB_API_BASE: 'https://cup.example.test', tournamentCheckoutRetryKeys: new Map(),
    TRIAL_GROUP_CHECKOUT_ENABLED: enabled,
    API_BASE: 'https://viva.example.test', TENANT_KEY: 'fixture',
    getServ2Origin: () => 'https://lk.example.test',
    apiCreateTournamentVivaBookingFromSubscription: async value => ({ routedSubscription: value }),
    createVivaPaymentWatcher: async () => ({ close() { closed = true; } }),
    buildTournamentPaymentReturnUrls: () => ({ successUrl: null, failUrl: null }),
    buildTournamentVivaTransactionPayload: input => ({ fixtureTransaction: true, ...(input.promoCode ? { promoCode: input.promoCode } : {}) }),
    pickString: (value, keys) => keys.map(key => value?.[key]).find(value => typeof value === 'string') || null,
    readVivaFailureCode: () => null,
    request: async (url, options) => { calls.push({ url, options }); return response; },
  };
  const fn = new Function(...Object.keys(dependencies), compiled + '\nreturn apiCreateTournamentVivaTransaction;')(...Object.values(dependencies));
  return { result: await fn(params), calls, closed };
}
const params = (trial = true) => ({ exerciseId: 'fixture-event', clientId: 'fixture-actor',
  exercise: { id: 'fixture-event', type: { id: trial ? 1755 : 605 } },
  product: { id: 'fixture-product', type: 'SERVICE', source: 'one-time' } });

test('frontend and backend recognize the same catalogue aliases', () => {
  for (const value of [{ typeId: 1755 }, { exerciseType: { id: 1755 } }, { exerciseType: 1755 },
    { exerciseType: ' 1755 ' }, { directionId: 4971 }, { exerciseDirection: 4971 },
    { direction: 4971 }, { exerciseDirectionId: 4971 }, [], {}, { name: 'Пробная групповая' }]) {
    assert.equal(helpers.isTrialGroupTraining(value), isTrialGroupExercise(value));
  }
});
test('unprovisioned trial checkout preserves the existing one-time route', async () => {
  const { calls, result, closed } = await invoke(params(), { error: { status: 400, message: 'Fixture validation' }, status: 400 }, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://viva.example.test/end-user/api/v2/fixture/transactions');
  assert.equal(calls[0].options.baseUrl, undefined);
  assert.deepEqual(JSON.parse(calls[0].options.body), { fixtureTransaction: true });
  assert.equal(calls[0].options.retries, 0);
  assert.equal(result.status, 400); assert.equal(closed, true);
});
test('trial route and eligibility copy require the same explicit build flag', () => {
  const config = ts.createSourceFile('config.tsx', read('../../src/consts/api_config.tsx'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declaration = config.statements.filter(ts.isVariableStatement)
    .flatMap(node => [...node.declarationList.declarations]).find(node => node.name.getText(config) === 'TRIAL_GROUP_CHECKOUT_ENABLED');
  const enabled = new Function('value', 'return ' + declaration.initializer.getText(config).replace('import.meta.env.VITE_TRIAL_GROUP_CHECKOUT_ENABLED', 'value'));
  for (const value of [undefined, '', 'false', 'TRUE', true]) assert.equal(enabled(value), false);
  assert.equal(enabled('true'), true);
  assert.match(read('../../src/components/group-schedule/GroupSchedulePage.tsx'), /TRIAL_GROUP_CHECKOUT_ENABLED && isTrialGroupTraining\(selectedTraining\)/);
});
test('trial one-time checkout never falls back to direct Viva after a failed gate', async () => {
  const { calls, result, closed } = await invoke(params());
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^\/lk\/trial-group-bookings\?operationId=trial-/);
  assert.equal(calls[0].options.baseUrl, 'https://lk.example.test');
  assert.equal(calls[0].options.retries, 0); assert.equal(closed, true); assert.equal(result.status, 503);
  assert.deepEqual(JSON.parse(calls[0].options.body), { exerciseId: 'fixture-event', productId: 'fixture-product', source: 'one-time', promoCode: null });
});
test('the trial schedule direction routes through the gate without a type or name marker', async () => {
  const target = params();
  target.exercise = { id: 'fixture-event', direction: { id: helpers.TRIAL_GROUP_DIRECTION_ID } };
  const { calls, result } = await invoke(target);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^\/lk\/trial-group-bookings\?operationId=trial-/);
  assert.equal(calls[0].options.baseUrl, 'https://lk.example.test');
  assert.equal(calls[0].options.retries, 0);
  assert.equal(result.status, 503);
});
test('uncertain checkout stops before client polling or a second provider POST', async () => {
  const { result, calls } = await invoke(params(), { error: null, status: 202, data: { state: 'PENDING_CONFIRMATION' } });
  assert.equal(result.error.status, 202); assert.equal(calls.length, 1);
});
test('subscription keeps server gateway; unsupported trial product cannot reach payment', async () => {
  const sub = params(); sub.product.source = 'client-subscription';
  assert.ok((await invoke(sub)).result.routedSubscription);
  const unsupported = params(); unsupported.product.source = 'subscription';
  const result = await invoke(unsupported); assert.equal(result.result.status, 409); assert.equal(result.calls.length, 0);
});
test('attempt stays stable on retry and only confirmed cancellation clears it', () => {
  const first = helpers.trialGroupCheckoutOperationId('fixture-event-cache', 'fixture-actor', 'fixture-product', null);
  assert.equal(helpers.trialGroupCheckoutOperationId('fixture-event-cache', 'fixture-actor', 'fixture-product', null), first);
  assert.notEqual(helpers.trialGroupCheckoutOperationId('fixture-event-cache', 'other', 'fixture-product', null), first);
  assert.notEqual(helpers.trialGroupCheckoutOperationId('fixture-event-cache', 'fixture-actor', 'fixture-product', null, 'client-one-time'), first);
  helpers.clearTrialGroupCheckoutOperations('fixture-event-cache');
  assert.notEqual(helpers.trialGroupCheckoutOperationId('fixture-event-cache', 'fixture-actor', 'fixture-product', null), first);
});

const eligibilityModule = ts.transpileModule(read('../../src/utils/trialGroupEligibilityCheck.ts'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const { resolveTrialGroupEligibilityCheck: decide } = new Function('exports', eligibilityModule + '\nreturn exports;')({});
test('eligibility UI allows only a successful enforced decision with zero to two visits', () => {
  for (const count of [0, 1, 2]) {
    assert.equal(decide({ status: 200, error: null, data: { eligible: true, mode: 'enforce', count } }).status, 'allowed');
  }
  for (const data of [null, {}, { eligible: true, mode: 'off', count: 0 },
    { eligible: true, mode: 'shadow', count: 0 }, { eligible: true, mode: 'enforce', count: 3 },
    { eligible: true, mode: 'enforce', count: -1 }, { eligible: true, mode: 'enforce', count: '0' },
    { eligible: false, mode: 'enforce', count: 0 }]) {
    assert.equal(decide({ status: 200, error: null, data }).status, 'error');
  }
  assert.equal(decide({ status: 202, error: null, data: { eligible: true, mode: 'enforce', count: 0 } }).status, 'error');
  assert.equal(decide({ status: 409, data: null,
    error: { raw: { details: { code: 'TRIAL_TRAINING_VISIT_LIMIT_EXCEEDED' } } } }).status, 'denied');
  assert.equal(decide({ status: 503, data: null, error: { raw: {} } }).status, 'error');
});
test('eligibility precheck sends only the target to the authenticated read-only action without retries', async () => {
  const source = ts.createSourceFile('group.ts', read('../../src/utils/groupScheduleApi.ts'), ts.ScriptTarget.Latest, true);
  const entry = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'apiCheckTrialGroupEligibility');
  const compiled = ts.transpileModule(entry.getText(source).replace(/^export /, ''), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const calls = [];
  const check = new Function('request', 'getServ2Origin', compiled + '\nreturn apiCheckTrialGroupEligibility;')(
    async (...args) => { calls.push(args); return { status: 503 }; }, () => 'https://lk.example.test');
  await check('fixture-event');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '/lk/trial-group-bookings');
  assert.deepEqual(calls[0][1], { baseUrl: 'https://lk.example.test', method: 'POST', auth: true,
    retries: 0, cache: 'no-store', body: JSON.stringify({ action: 'check', exerciseId: 'fixture-event' }) });
});

test('Spanish individual/split training preserves one-time checkout and its separate promo code', async () => {
  const target = params(false);
  target.exercise.direction = { name: 'Индивидуальная/сплит тренировка Испанский тренер 🇪🇸' };
  target.promoCode = 'FIXTURE-PROMO';
  const { calls, result } = await invoke(target, { error: { status: 400, message: 'Fixture validation' }, status: 400 }, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://viva.example.test/end-user/api/v2/fixture/transactions');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(result.status, 400, 'the request reaches the existing provider path instead of the subscription refusal');
});

test('child tournament rejects stale subscription purchases and forwards a one-time promo', async () => {
  const target = params(false);
  target.checkoutContext = 'tournament';
  target.exercise.direction = { id: 7108 };
  target.promoCode = 'FIXTURE-PROMO';
  for (const staleProduct of [{ source: 'subscription' }, { isCustomTournamentEnergy: true }]) {
    const { calls, result } = await invoke({ ...target, product: { ...target.product, ...staleProduct } });
    assert.equal(result.status, 409);
    assert.deepEqual(calls, []);
  }
  const { calls } = await invoke(target, { error: { status: 400, message: "Fixture validation" }, status: 400 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://cup.example.test/tournaments/fixture-event/checkout');
  assert.equal(calls[0].options.retries, 0);
  assert.deepEqual(JSON.parse(calls[0].options.body), { productId: target.product.id, source: 'one-time', promoCode: 'FIXTURE-PROMO', successUrl: null, failUrl: null });
});

test('New Year direction rejects visits, stale prices and promo codes before checkout', async () => {
  const target = params(false);
  target.checkoutContext = 'tournament';
  target.exercise = { direction: { id: 7583 }, type: { id: 839 } };
  for (const override of [{ source: 'subscription' }, { source: 'client-subscription' }, { source: 'client-one-time' },
    { type: 'SUBSCRIPTION' }, { isCustomTournamentEnergy: true }, { discountAmount: 500 },
    { tournamentDiscountQuote: {}, lk1MoneyDiscountCandidate: true }, { groupDiscountQuote: {} }]) {
    const { calls, result } = await invoke({ ...target, product: { ...target.product, ...override } });
    assert.equal(result.status, 409);
    assert.match(result.error.message, /разовая оплата/);
    assert.deepEqual(calls, []);
  }
  const promo = await invoke({ ...target, promoCode: 'FIXTURE-PROMO' });
  assert.equal(promo.result.status, 409);
  assert.deepEqual(promo.calls, []);
  const { calls } = await invoke(target, { error: { status: 400, message: 'Fixture validation' }, status: 400 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://cup.example.test/tournaments/fixture-event/checkout');
  assert.equal(calls[0].options.retries, 0);
  assert.deepEqual(JSON.parse(calls[0].options.body), { productId: target.product.id, source: 'one-time', promoCode: null, successUrl: null, failUrl: null });
});
