import { isKidsAcademyTraining } from "../../src/utils/kidsTrainingSubscriptions.ts";
import { isChildTournamentExercise } from "../../src/utils/tournamentSubscriptionDiscount.ts";
import { resolveSubscriptionCategoryDailyLimitCategoryFromEvent } from "../../src/utils/subscriptionCategoryDailyLimit.ts";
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
async function invoke(params, response = { error: { status: 503, message: 'Fixture unavailable' }, status: 503 },
  enabled = true, localTrainingOrigin = null, levelWriterEnabled = Boolean(localTrainingOrigin)) {
  const calls = []; let closed = false;
  const dependencies = { ...helpers, isSpanishTrainingExercise, isChildTournamentExercise, isKidsAcademyTraining,
    TRIAL_GROUP_CHECKOUT_ENABLED: enabled, resolveSubscriptionCategoryDailyLimitCategoryFromEvent,
    isResidentDayTournament: () => false,
    groupTrainingLevelOrigin: localTrainingOrigin, groupTrainingLevelPath: "/lk/level-group-bookings",
    groupTrainingLevelWriterEnabled: levelWriterEnabled,
    API_BASE: 'https://viva.example.test', TENANT_KEY: 'fixture',
    getServ2Origin: () => 'https://lk.example.test',
    resolveConfiguredAuthMode: () => 'legacy',
    apiCreateTournamentVivaBookingFromSubscription: async (value, baseUrl) => ({ routedSubscription: value, baseUrl }),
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
test('with both controlled routes disabled, the trial checkout keeps its previous one-time route', async () => {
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
test('LEVEL local group checkout makes one managed request with no direct Viva fallback', async () => {
  const local = 'http://127.0.0.1:21000';
  const unavailable = { error: { status: 503, message: 'Fixture unavailable' }, status: 503 };
  const ordinary = await invoke({ ...params(false), groupLevelCheckout: true }, unavailable, true, local);
  assert.equal(ordinary.calls.length, 1);
  assert.match(ordinary.calls[0].url, /^\/lk\/level-group-bookings\?operationId=trial-/);
  assert.equal(ordinary.calls[0].options.baseUrl, local);
  assert.deepEqual(Object.keys(JSON.parse(ordinary.calls[0].options.body)).sort(),
    ['exerciseId', 'productId', 'promoCode', 'returnAuthMode', 'source']);
  assert.equal(JSON.parse(ordinary.calls[0].options.body).returnAuthMode, 'legacy');
  assert.equal(ordinary.closed, false);
  assert.equal(ordinary.result.status, 503);
  const trial = await invoke(params(), unavailable, true, local);
  assert.equal(trial.calls.length, 1);
  assert.match(trial.calls[0].url, /^\/lk\/trial-group-bookings\?operationId=trial-/);
  assert.equal(trial.calls[0].options.baseUrl, local);
});

test('enabled group writer selects the existing SERV2 ingress and reuses the attempt after renewal', async () => {
  const config = read('../../src/utils/groupTrainingLevel.ts').replace(/^import .*$/gm, '')
    .replaceAll('import.meta.env.', 'settings.');
  const transpiled = ts.transpileModule(config, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const setup = new Function('exports', 'settings', 'SERV2', transpiled + '\nreturn exports;');
  const ingress = 'https://lk.example.test/seliger';
  const settings = { VITE_LK_LEVEL_GROUP_WRITER_ENABLED: 'true' };
  const { groupTrainingLevelOrigin, groupTrainingLevelWriterEnabled } = setup({}, settings, ingress);
  assert.equal(groupTrainingLevelOrigin, ingress);
  assert.equal(groupTrainingLevelWriterEnabled, true);
  assert.equal(setup({}, { ...settings, VITE_LK_LEVEL_GROUP_LOCAL_ORIGIN: 'https://elsewhere.invalid' },
    ingress).groupTrainingLevelOrigin, null);
  assert.equal(setup({}, settings, 'http://lk.example.test').groupTrainingLevelOrigin, null);
  const exercise = { ...params(false), groupLevelCheckout: true };
  const rejected = await invoke(exercise, { error: { status: 401 }, status: 401 }, false, ingress);
  const renewed = await invoke(exercise, { data: { state: 'PENDING_CONFIRMATION' }, status: 202 }, false, ingress);
  assert.equal(rejected.calls.length, 1);
  assert.equal(renewed.calls.length, 1);
  assert.equal(renewed.calls[0].url, rejected.calls[0].url);
  for (const call of [rejected.calls[0], renewed.calls[0]]) {
    assert.equal(call.options.baseUrl, ingress);
    assert.equal(call.options.retries, 0);
    assert.match(call.url, /^\/lk\/level-group-bookings\?operationId=trial-/);
  }
});

test('enabled LEVEL route stops before any write if its origin is missing', async () => {
  for (const target of [params(false), params(), { ...params(false), groupLevelCheckout: true }]) {
    const checkout = await invoke(target, undefined, false, null, true);
    assert.deepEqual(checkout.calls, []);
    assert.equal(checkout.result.status, 503);
  }
  const trial = await invoke(params(), undefined, false, 'http://127.0.0.1:21000');
  assert.equal(trial.calls.length, 1);
  assert.match(trial.calls[0].url, /^\/lk\/trial-group-bookings\?operationId=trial-/);
  const owned = params(false);
  owned.product.source = 'client-subscription';
  const misconfigured = await invoke(owned, undefined, false, null, true);
  assert.equal(misconfigured.result.status, 503);
  assert.equal(misconfigured.result.routedSubscription, undefined);
  const configured = await invoke(owned, undefined, false, 'http://127.0.0.1:21000');
  assert.equal(configured.result.baseUrl, 'http://127.0.0.1:21000');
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
  target.exercise.direction = { id: 7108 };
  target.promoCode = 'FIXTURE-PROMO';
  for (const staleProduct of [{ source: 'subscription' }, { isCustomTournamentEnergy: true }]) {
    const { calls, result } = await invoke({ ...target, product: { ...target.product, ...staleProduct } });
    assert.equal(result.status, 409);
    assert.deepEqual(calls, []);
  }
  const { calls } = await invoke(target, { error: { status: 400, message: "Fixture validation" }, status: 400 });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/transactions$/);
  assert.deepEqual(JSON.parse(calls[0].options.body), { fixtureTransaction: true, promoCode: 'FIXTURE-PROMO' });
});
