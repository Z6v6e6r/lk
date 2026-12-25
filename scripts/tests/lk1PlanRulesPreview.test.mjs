import {composeResidencyPreview, optimizeResidencyPreviewUsageReads} from '../lib/residencyBookingSources.mjs';
import { ORBIT_PRODUCT_ID, ORBIT_STUDIOS, patchOrbitPreview } from '../patch_live_lk1_orbit.mjs';
import { RA_BOOST_PRODUCT_ID, buildRaBoostPlanRulesTransition } from '../patch_live_lk1_ra_boost_parity.mjs';
import {RESIDENCY_PRODUCT_ID} from '../lib/residencyBookingContext.mjs';
import {residencyFixture} from './fixtures/residency-booking-context.mjs';
// Preview == booking: the advisory preview resolves the plan rule with the same
// shared resolver the booking gateway embeds (scripts/lib/lk1PlanRules.mjs) and
// hands the evaluator exactly the policy input the write path would hand it.
// Node-RED function bodies cannot import, so the release builder embeds the
// resolver into the router's sandbox scope; this harness reproduces that embed.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import vm from 'node:vm';
import { extractSubscriptionPricePreviewSource } from '../lib/subscriptionPricePreviewSources.mjs';
import { buildHubPolicyTransition } from '../lib/lk1HubPolicyTransition.mjs';
import { PREVIEW_CANONICAL_SOURCE_SHA256, assertCanonicalExports, canonicalReferences, previewSources } from '../patch_nodered_subscription_price_preview.mjs';

const read = relative => fs.readFileSync(new URL(relative, import.meta.url), 'utf8');
// Line A owns scripts/lib/lk1PlanRules.mjs and the release composition embeds
// that exact file. Until it lands in this branch the suite skips rather than
// grading the router against a hand-written stand-in.
const resolverPath = new URL('../lib/lk1PlanRules.mjs', import.meta.url);
const requiresResolver = { skip: fs.existsSync(resolverPath) ? false
  : 'Line A module scripts/lib/lk1PlanRules.mjs is not in this worktree' };
const library = fs.existsSync(resolverPath) ? fs.readFileSync(resolverPath, 'utf8') : '';
const router = read('../nodered_subscription_price_preview_nodes/router.js');
// Line B owns scripts/nodered_lk1_hub_nodes/evaluator.js and lands the
// cap-as-discount decision. Until it reaches this branch the parity half of the
// suite is graded against that sibling worktree revision (or LK1_EVALUATOR_MODULE).
const evaluatorCandidates = [process.env.LK1_EVALUATOR_MODULE].filter(Boolean)
  .concat(['../nodered_lk1_hub_nodes/evaluator.js',
    '/private/tmp/lk1-rules-b-evaluator/scripts/nodered_lk1_hub_nodes/evaluator.js']);
const evaluatorPath = evaluatorCandidates.find(candidate => {
  try {
    const text = fs.readFileSync(candidate.startsWith('/') ? candidate : new URL(candidate, import.meta.url), 'utf8');
    return text.includes('aboveActiveLimit');
  } catch { return false; }
});
const evaluator = evaluatorPath ? fs.readFileSync(evaluatorPath.startsWith('/') ? evaluatorPath
  : new URL(evaluatorPath, import.meta.url), 'utf8') : fs.readFileSync(new URL('../nodered_lk1_hub_nodes/evaluator.js', import.meta.url), 'utf8');
const sources = {
  booking: read('../nodered_subscription_booking_nodes/fn_subscription_booking_router.js'),
  gateway: read('../nodered_lk1_hub_nodes/gateway.js'),
  hooks: read('../nodered_lk1_hub_nodes/gateway_hooks.js'),
  product: read('../nodered_subscription_product_nodes/gateway.js'),
  split: read('../nodered_games_nodes/fn_split_router.js'),
};
const constant = name => {
  if (!library) return null;
  const matched = new RegExp(`(?:export )?const ${name} = ("[^"]*")`).exec(library);
  assert.ok(matched, `Resolver constant ${name} must stay a literal in scripts/lib/lk1PlanRules.mjs`);
  return JSON.parse(matched[1]);
};
const RULE_FIELDS = library ? JSON.parse(/const LK1_PLAN_RULE_FIELDS = (\[[^\]]*\])/.exec(library)[1]) : [];
const HUB_PRODUCT_ID = constant('LK1_HUB_PRODUCT_ID');
const PLAN_FROM = constant('LK1_PLAN_RULES_FROM');
const PLAN_RULES_GLOBAL = constant('LK1_PLAN_RULES_GLOBAL');
const STATION_EXCLUSIONS_GLOBAL = constant('LK1_STATION_EXCLUSIONS_GLOBAL');
const policy = { productId: HUB_PRODUCT_ID };
for (const field of RULE_FIELDS) policy[field] = { maxActiveBookings: 4, freeGameMinutesPerDay: 60,
  gameOverageDiscountPercent: 30, groupTrainingDiscountPercent: 50, tournamentDiscountPercent: 50 }[field];
const HUB_POLICY_GLOBAL = 'subscriptions_lk1_product_policy';
// Plan products named by the rollout contract (docs/LK1_ENFORCEMENT_ROLLOUT_COORDINATION.md §1).
const RA = 'b91e14d1-fe6e-4d0b-be39-3e45ad86b759';
const ACADEMY = '9eb8a7a4-c195-492a-95e4-3fb82899ac10';
const FRIENDSHIP = 'b2e6a9d4-53b5-4f79-87ec-3fb076381e9b';
const PATRIOTS = '37ab3713-4431-4815-96ba-d7ece76a9241';
const PROMO = '6bda152b-0a9c-4308-82d0-3cd4e6aa680d';
const UNKNOWN = '5a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d';

// Canonical helper closure: the roots the release builder extracts for the
// preview node, resolved across the node sources that compose the booking graph.
const ROOTS = ['isObj', 'unwrapRecord', 'isValidDateKey', 'hasCompleteBookingList', 'bookingId', 'bookingClientId',
  'normalizeId', 'collectExactProductIds', 'collectSubscriptionPurchaseDateEvidence', 'normalizePurchaseDateMoscow',
  'mergeBookings', 'isInactiveBooking', 'isSubscriptionBooking', 'bookingSubscriptionId', 'eventDate',
  'eventDurationMinutes', 'eventStartsAt', 'exerciseRoomId', 'resolveCategory', 'resolvePlanKey',
  'compatibilityPlanKey', 'PLAN_CATEGORIES', 'resolveLimitMode', 'extractItems', 'managedExternalEventTypeId',
  'identitySelected', 'identityOwned', 'identityMoneyOwned', 'lk1LifecycleInstant', 'lk1Fields', 'lk1Config',
  'exerciseDirectionId', 'LK1_FREE_FIRST_EVENT_PRODUCTS', 'LK1_FREE_FIRST_EVENT_DIRECTION_SCOPES', 'lk1OperationCategory',
  // Referenced by the product-identity helpers, which never declare it: the
  // composition has to carry it as a contract constant (see PREVIEW_CONTRACT_ROOTS).
  'LK1_OVERLAY_HUB_PRODUCT_ID', 'MANAGED_ENFORCEMENT_PURCHASE_FROM'];
const declared = new Set();
const parts = [];
for (const root of ROOTS) {
  let extracted = null;
  for (const source of Object.values(sources)) {
    try { extracted = extractSubscriptionPricePreviewSource({ source, label: root, roots: [root] }); break; } catch { /* next source */ }
  }
  assert.ok(extracted, `Cannot extract canonical helper ${root}`);
  // The extractor returns dependencies first, so shared helpers are declared
  // once and each later root contributes only what is still missing.
  const file = ts.createSourceFile(`${root}.js`, extracted.source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      if (declared.has(statement.name.text)) continue;
      declared.add(statement.name.text);
      parts.push(statement.getText(file));
      continue;
    }
    // A variable statement may carry several declarations; only the ones that
    // are still missing may enter, never a shared dependency that is already in.
    const fresh = statement.declarationList.declarations.filter(declaration => ts.isIdentifier(declaration.name)
      && !declared.has(declaration.name.text));
    for (const declaration of fresh) declared.add(declaration.name.text);
    if (!fresh.length) continue;
    const keyword = statement.declarationList.flags & ts.NodeFlags.Let ? 'let' : 'const';
    parts.push(`${keyword} ${fresh.map(declaration => declaration.getText(file)).join(', ')};`);
  }
}
const helperSource = parts.join('\n');
// The court tariff extractor is the same canonical helper the release builds in.
// The allowance recompute the preview embeds: the booking gateway's own
// instance-scoped block, so the free-minute ledger cannot drift between them.
const usageStart = 'if (ctx.step === "lk1_usage_operations") {';
const usageEnd = 'if (ctx.step === "lk1_policy_decision") {';
assert.equal(sources.gateway.split(usageStart).length, 2, 'Booking gateway allowance block must exist');
assert.equal(sources.gateway.split(usageEnd).length, 2);
const gatewayUsage = sources.gateway.slice(sources.gateway.indexOf(usageStart), sources.gateway.indexOf(usageEnd));
// `resolveSplitSubscriptionLifecycle`/`filterSplitEligibleSubscriptions` reach the
// node as the transpiled availability helper, exactly like the release build.
const availability = ts.transpileModule(read('../../src/components/games/splitSubscriptionAvailability.ts'), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText;
assert.doesNotMatch(availability, /\brequire\s*\(/);
// The release reads the live booking node; this synthetic body carries the same
// roots and anchors so the real composition path is exercised here.
const availabilitySource = `const preflightAvailability = (() => { const exports = {}; \n${availability}\n return exports; })();`;
const topokratySource = read('../lib/topokratyExclusion.mjs').replace(/^export /gm, '')
  + '\n// TOPOKRATY_SUBSCRIPTION_UNAVAILABLE';
const configuredParts = parts.filter(text => !/^const lk1Config = /.test(text));
const helperWithoutConfig = configuredParts.join('\n');
const entrySource = read('../nodered_subscription_price_preview_nodes/entry.js');
const finalSource = read('../nodered_subscription_price_preview_nodes/final.js');
// The allowance block the installed body carries, restored to the pre-patch
// shape `patchPaidBenefitUsage` expects; the composition then patches it back to
// exactly the gateway block this test grades against.
const installedUsage = gatewayUsage.replace(/ {4}\/\/ AUDIT_BINDING_START[\s\S]*? {4}\/\/ AUDIT_BINDING_END\n/, '')
  .replace('if (coveredId) benefitBookings.add(coveredId);', 'if (operation.bookingId) benefitBookings.add(normalizeId(operation.bookingId));')
  .replace('if (coveredId) coveredBookings.add(coveredId);', 'if (operation.bookingId) coveredBookings.add(normalizeId(operation.bookingId));')
  .replace('activeServices: new Set(active.map(booking => normalizeId(bookingId(booking)))).size,', 'activeServices: active.length,')
  .replace('\n  const benefitBookings = new Set();', '')
  .replace('!isValidDateKey(operation.serviceDate)', 'operation.serviceDate !== ctx.serviceDate')
  .replace('    if (operation.bookingId) benefitBookings.add(normalizeId(operation.bookingId));\n', '')
  .replace('    if (operation.serviceDate !== ctx.serviceDate) continue;\n', '')
  .replace('\n    || benefitBookings.has(normalizeId(bookingId(booking)))', '');
const policyAnchor = 'if (ctx.step === "lk1_policy_decision") { return null; }';
const defaultCoverageTables = ['LK1_FREE_FIRST_EVENT_PRODUCTS', 'LK1_FREE_FIRST_EVENT_DIRECTION_SCOPES']
  .filter(name => !declared.has(name))
  .map(name => new RegExp(`const ${name} = Object\\.freeze\\(\\{[\\s\\S]*?\\}\\);`).exec(sources.gateway)[0]).join('\n');
const bookingBody = ({ base = helperSource, reader = '', config = null } = {}) => [base
  + (config === null ? '' : `\nconst lk1Config = ${config};`),
  availabilitySource, topokratySource, reader, defaultCoverageTables, installedUsage, policyAnchor].join('\n');
const syntheticEvaluator = evaluator;
const syntheticSplit = sources.split;
const syntheticJoin = read('../nodered_games_nodes/fn_split_join_prepare.js');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const hubTransition = () => buildHubPolicyTransition({ expectedPrior: null, desired: policy });
const syntheticFlow = ({ body, initialize, evaluatorSource = syntheticEvaluator } = {}) => [
  { id: 'lk_subscription_booking_router_20260804', type: 'function', func: body, initialize },
  { id: '8f7bd5b482fe9763', type: 'function', func: syntheticSplit },
  { id: 'e92e68bf3f08a70c', type: 'function', func: syntheticJoin },
  { id: 'lk_subscription_managed_policy_20260820', type: 'function', func: evaluatorSource },
];
const syntheticPins = body => ({ booking: sha(body), pricing: sha(syntheticSplit), join: sha(syntheticJoin),
  evaluator: sha(syntheticEvaluator) });
// The production composition builds the node the preview actually runs. It is
// lazy so the suite still loads (and skips) before line A's module lands here.
const syntheticBody = requiresResolver.skip ? null : bookingBody({ reader: hubTransition().reader });
const composed = requiresResolver.skip ? null : previewSources(syntheticFlow({ body: syntheticBody,
  initialize: hubTransition().initialize }), { pins: syntheticPins(syntheticBody) });


// October 2 incident: the installed gateway moved the coverage helper out of the
// usage step. Compose that layout from tracked, pure helpers and synthetic data;
// no private flow, provider reads or writes are needed for this regression.
const usageFile = ts.createSourceFile('usage.js', gatewayUsage, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
const coverageDeclaration = usageFile.statements[0].thenStatement.statements.find(statement =>
  ts.isVariableStatement(statement) && statement.declarationList.declarations.some(declaration =>
    declaration.name.getText(usageFile) === 'lk1FreeFirstEventCovers')).getText(usageFile);
const hoistedUsage = gatewayUsage.replace(coverageDeclaration, '');
const gatewayFile = ts.createSourceFile('gateway.js', sources.gateway, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
const usageHelpers = ['exerciseDirectionId', 'lk1OperationCategory'].map(name =>
  gatewayFile.statements.find(statement => ts.isVariableStatement(statement)
    && statement.declarationList.declarations.some(declaration => declaration.name.getText(gatewayFile) === name))
    .getText(gatewayFile)).join('\n');
const coverageTables = `const LK1_FREE_FIRST_EVENT_PRODUCTS = {
  'fixture-covered': ['group_training', 'tournament'],
  'fixture-scoped': ['group_training', 'tournament']
};
const LK1_FREE_FIRST_EVENT_DIRECTION_SCOPES = { 'fixture-scoped': [5278] };`;
const hoistedBase = parts.filter(text => !/^const (LK1_FREE_FIRST_EVENT_PRODUCTS|LK1_FREE_FIRST_EVENT_DIRECTION_SCOPES|exerciseDirectionId|lk1OperationCategory)\s*=/.test(text)).join('\n');
const hoistedBody = [hoistedBase, availabilitySource, topokratySource, hubTransition().reader,
  coverageTables, usageHelpers, coverageDeclaration, hoistedUsage + policyAnchor].join('\n');
const hoistedPreview = previewSources(syntheticFlow({ body: hoistedBody, initialize: hubTransition().initialize }), {
  pins: syntheticPins(hoistedBody), installedUsageSha256: sha(hoistedUsage),
});
const composedUsage = body => new Function('global', `${body.slice(0, body.length - router.length)}
return canonicalUsage;`)({ get: () => null });
const generatedUsage = composedUsage(hoistedPreview.router);
const usageMessage = ({ productId = 'fixture-covered', category = 'group_training', directionId = 5278,
  bookings = [], activeBookings = [], operations = [] } = {}) => ({ payload: operations,
  _subscriptionBooking: { step: 'lk1_usage_operations', tenantKey: 'fixture-tenant', actorClientId: 'fixture-actor',
    clientSubscriptionId: 'fixture-instance', serviceDate: '2026-10-02', category,
    managedAction: category === 'open_game' ? 'BOOK_GAME' : 'BOOK_GROUP_TRAINING',
    lk1ProductIdentity: { subscription: { visitsLeft: 3 } },
    lk1: { rule: { ...policy, productId }, bookings, activeBookings,
      target: { category: category.toUpperCase(), directionId } } } });
const usageBooking = (directionId = 5278, subscriptionId = 'fixture-instance') => ({
  id: 'fixture-booking', clientSubscriptionId: subscriptionId, paymentType: 'SUBSCRIPTION',
  exerciseDate: '2026-10-02', exercise: { id: 'fixture-event', typeId: 839, direction: { id: directionId } },
});
const usageOperation = (state = 'CONFIRMED', subscriptionId = 'fixture-instance') => ({
  tenantKey: 'fixture-tenant', actorClientId: 'fixture-actor', clientSubscriptionId: subscriptionId,
  state, serviceDate: '2026-10-02', category: 'tournament', bookingId: 'fixture-booking',
  lk1: { decision: {}, target: { directionId: 5278 } },
});

test('generated usage resolves hoisted coverage helpers on an empty day for every category', () => {
  for (const category of ['open_game', 'group_training', 'tournament']) {
    const message = usageMessage({ category });
    generatedUsage(message);
    assert.equal(message.previewError, undefined);
    assert.deepEqual(message._managedSubscriptionPolicyInput.usage.freeFirstEvent,
      category === 'open_game' ? { covered: false } : { covered: true, usedEventsToday: 0, visitsLeft: 3 });
  }
});

test('generated usage resolves booking direction without widening scoped coverage', () => {
  for (const direction of [5278, 2617, undefined]) {
    const message = usageMessage({ productId: 'fixture-scoped', category: 'tournament',
      bookings: [{ ...usageBooking(), exercise: { typeId: 839, direction: { id: direction } } }] });
    generatedUsage(message);
    assert.equal(message.previewError, undefined);
    assert.equal(message._managedSubscriptionPolicyInput.usage.freeFirstEvent.usedEventsToday,
      direction === 5278 ? 1 : 0);
    const operationMessage = usageMessage({ productId: 'fixture-scoped', category: 'tournament',
      operations: [{ ...usageOperation(), lk1: { decision: {}, target: { directionId: direction } } }] });
    generatedUsage(operationMessage);
    assert.equal(operationMessage.previewError, undefined);
    assert.equal(operationMessage._managedSubscriptionPolicyInput.usage.freeFirstEvent.usedEventsToday,
      direction === 5278 ? 1 : 0);
  }
  const outside = usageMessage({ productId: 'fixture-scoped', category: 'tournament', directionId: 2617 });
  generatedUsage(outside);
  assert.deepEqual(outside._managedSubscriptionPolicyInput.usage.freeFirstEvent, { covered: false });
});

test('generated usage preserves instance filtering, operation states and booking deduplication', () => {
  for (const state of ['CONFIRMED', 'FAILED', 'RELEASED']) {
    const message = usageMessage({ category: 'tournament', bookings: [usageBooking(), usageBooking(5278, 'other-instance')],
      activeBookings: [usageBooking(), usageBooking()],
      operations: [usageOperation(state), usageOperation('CONFIRMED', 'other-instance')] });
    generatedUsage(message);
    assert.equal(message.previewError, undefined);
    const usage = message._managedSubscriptionPolicyInput.usage;
    assert.equal(usage.freeFirstEvent.usedEventsToday, 1);
    assert.equal(usage.activeServices, 1);
    assert.equal(usage.usedOrReservedFreeMinutesToday, 0);
  }
  const released = usageMessage({ operations: [usageOperation('RELEASED')] });
  generatedUsage(released);
  assert.equal(released._managedSubscriptionPolicyInput.usage.freeFirstEvent.usedEventsToday, 0);
});

test('generated usage retains fail-closed membership validation', () => {
  const message = usageMessage({ bookings: [{ ...usageBooking(), subscriptionId: 'conflicting-instance' }] });
  generatedUsage(message);
  assert.equal(message.previewError, 'LK1_BOOKING_SUBSCRIPTION_ID_UNRESOLVED');
  assert.equal(message._managedSubscriptionPolicyInput, undefined);
});

test('a reviewed generation with step-local coverage still composes and executes', () => {
  // The same helper can remain inside the step in an older generation. It must
  // not be requested as a top-level extraction root merely because text matches.
  const body = [hoistedBase, availabilitySource, topokratySource, hubTransition().reader,
    coverageTables, usageHelpers, gatewayUsage + policyAnchor].join('\n');
  const preview = previewSources(syntheticFlow({ body, initialize: hubTransition().initialize }), {
    pins: syntheticPins(body), installedUsageSha256: sha(gatewayUsage),
  });
  const message = usageMessage();
  composedUsage(preview.router)(message);
  assert.equal(message.previewError, undefined);
  assert.deepEqual(message._managedSubscriptionPolicyInput.usage.freeFirstEvent,
    { covered: true, usedEventsToday: 0, visitsLeft: 3 });
});

const makeComposition = (composed, expectedRouter = router) => {

  if (!composed) return null;
  assert.ok(composed.router.endsWith(expectedRouter), 'The composed node must end with the expected preview router body');
  // The allowance recompute reaches the node through the same paid-join
  // transformation the booking gateway applies, on the installed block shape.
  assert.ok(composed.router.includes('activeServiceScope: "SUBSCRIPTION_BENEFIT_ONLY"'),
    'The composed allowance must stay instance-scoped');
  assert.ok(composed.router.includes('benefitBookings'), 'The composed allowance must count paid benefits');
  const canonicalPrefix = composed.router.slice(0, composed.router.indexOf('\nconst pricing'));
  const bodyIndex=composed.router.indexOf('// Diagnostic observer:');
  const nodePrefix = composed.router.slice(0,bodyIndex);
  const routerBody=composed.router.slice(bodyIndex);
  const factorySource = `${nodePrefix}
const lk1PlanTrace = (code, stepName) => { if (global.__trace) global.__trace.push([code, stepName]); };
const __router = (msg, global, node) => {
${routerBody
  .replace("const stop = (code, status = 503) => {",
    "const stop = (code, status = 503) => { if (typeof lk1PlanTrace === 'function') lk1PlanTrace('STOP ' + code);")}
};
const __entry = (msg, global, node) => {
${entrySource}
};
const __final = (msg, global, node) => {
${finalSource}
};
return { canonical, entry: __entry, router: __router, final: __final };`;
  return { canonicalPrefix, nodePrefix, factorySource,
    createScope: vm.compileFunction(factorySource, ['global', 'node'], { parsingContext: vm.createContext({}) }) };
};
const composition = makeComposition(composed);
const guardedBody = syntheticBody + '\n// PRO_TRAINING_SUBSCRIPTION_UNAVAILABLE';
const guardedComposition = makeComposition(previewSources(syntheticFlow({ body: guardedBody, initialize: hubTransition().initialize }), { pins: syntheticPins(guardedBody) }));
/** One composed sandbox scope with the rule globals the preview reads. */
const previewScope = (options = {}) => {
  const globals = { [HUB_POLICY_GLOBAL]: options.hubPolicy === undefined ? policy : options.hubPolicy,
    [PLAN_RULES_GLOBAL]: options.planRules === undefined ? planRulesGlobal(options.planRows || []) : options.planRules,
    [STATION_EXCLUSIONS_GLOBAL]: options.stationExclusions };
  const host = { get: key => globals[key], __trace: [] };
  return { host, scope: composition.createScope(host, { warn() {} }) };
};
const routerOutputs = (scope, host, msg) => {
  const outputs = scope.router(msg, host, { warn() {} });
  const index = Array.isArray(outputs) ? outputs.findIndex(Boolean) : -1;
  assert.ok(index >= 0, 'Every preview step must terminate on a wired output');
  const refusals = (host.__trace || []).filter(entry => String(entry[0]).startsWith('STOP '));
  host.__trace = [];
  if (refusals.length) throw new Error('stop: ' + JSON.stringify(refusals));
  return outputs[index];
};

const EVALUATOR = vm.compileFunction(evaluator, ['msg'], { parsingContext: vm.createContext({}) });

const planRule = (productId, planKey, enforceFrom = PLAN_FROM) => ({ productId, planKey, enforceFrom,
  maxActiveBookings: policy.maxActiveBookings, freeGameMinutesPerDay: policy.freeGameMinutesPerDay,
  gameOverageDiscountPercent: policy.gameOverageDiscountPercent,
  groupTrainingDiscountPercent: policy.groupTrainingDiscountPercent,
  tournamentDiscountPercent: policy.tournamentDiscountPercent });
const planRulesGlobal = rows => ({ formatVersion: 1, rules: rows.map(({ productId, planKey, enforceFrom }) =>
  planRule(productId, planKey, enforceFrom === undefined ? PLAN_FROM : enforceFrom)) });
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = uuid(1), station = uuid(2), room = uuid(3), master = uuid(4), service = uuid(5);
const startsAt = '2099-09-21T07:00:00+03:00';
const target = { targetKind: 'NEW_GAME', slotId: 'slot:fixture', stationId: station, roomId: room,
  masterServiceId: master, subServiceIds: [service], startsAt, durationMinutes: 90, shareCount: 4 };
const subscription = (productId, extra = {}) => ({ subscriptionId: uuid(20), status: 'ACTIVE',
  purchaseDate: `${PLAN_FROM}T06:40:26`, activationDate: '2026-09-02T12:22:12', expirationDate: '2100-09-07',
  visitsLeft: 40, hasStudioLimitation: false, hasTypeLimitation: true, availableTypes: [{ id: 1613 }],
  hasDirectionLimitation: true, availableDirections: [{ id: 4588 }],
  product: { id: productId, name: 'Fixture plan' }, ...extra });
// The evaluator keeps its {"ineligible", "eligible"} project/enforce wiring; the
// decision is attached to whichever port the node emits on.
const evaluation = input => {
  const outputs = EVALUATOR({ _managedSubscriptionPolicyInput: input });
  const emitted = outputs[0] || outputs[1];
  return emitted ? emitted._managedSubscriptionPolicyDecision : null;
};

/** Drive the real preview state machine with stubbed provider reads. */
function preview(options = {}) {
  const evaluate = options.evaluatorBody ? input => {
    const message = { _managedSubscriptionPolicyInput: input };
    new Function('msg', options.evaluatorBody)(message);
    return message._managedSubscriptionPolicyDecision;
  } : evaluation;
  const subscriptions = options.subscriptions || [subscription(HUB_PRODUCT_ID)];
  const planRows = (options.planProducts || []).map((productId, index) =>
    ({ productId, planKey: index === 0 ? 'ra' : 'promo_academy' }));
  const globals = { [HUB_POLICY_GLOBAL]: options.hubPolicy === undefined ? policy : options.hubPolicy,
    [PLAN_RULES_GLOBAL]: options.planRules === undefined ? planRulesGlobal(planRows) : options.planRules,
    // An absent exclusion global is the released runtime's "no exclusions" state.
    [STATION_EXCLUSIONS_GLOBAL]: options.stationExclusions,
    // The game router reads the room/studio tariff through the admin service token.
    vivacrm_access_token: 'fixture-admin', vivacrm_token_expires_at: Date.now() + 60000, ...options.globals };
  const host = { get: key => globals[key], __trace: [] };
  const scope = (options.composition || (options.groupExercise ? guardedComposition : composition)).createScope(host, { warn() {} });
  const instanceKey = id => JSON.stringify(['instance', 'iSkq6G', actor, id]);
  const instances = options.instances || subscriptions.map(row => ({ _id: instanceKey(row.subscriptionId),
    kind: 'instance', tenantKey: 'iSkq6G', actorClientId: actor, subscriptionId: row.subscriptionId,
    productId: row.product.id }));
  const catalog = [...new Set(subscriptions.map(row => row.product.id))].map(productId =>
    ({ _id: JSON.stringify(['product', 'iSkq6G', productId]), kind: 'product', tenantKey: 'iSkq6G',
      productId, name: 'Fixture plan' }));
  const provider = {
    subscriptions: { content: subscriptions, totalElements: subscriptions.length },
    activeBookings: { content: options.active || [], totalElements: (options.active || []).length },
    historyBookings: { content: options.history || [], totalElements: (options.history || []).length },
    metadata: instances, catalog, operations: options.operations || [],
    groupExercise: options.exercise || options.groupExercise,
    groupTariff: [{ id: options.exercise ? uuid(99) : service, productType: 'SERVICE', cost: options.exercise ? 600000 : 550000 }],
    room: { id: room }, studios: [{ id: options.target?.stationId || station }], subservices: [{ id: service }],
    // Viva scopes the exact tariff by sub-service id; the canonical extractor
    // reads that envelope (major units) and the router converts to minor ones.
    price: options.price || { [service]: { calculation: { fixture: { basePrice: { valueFrom: 2800 }, impacts: [] } } } },
    ...(options.game ? { game: [options.game] } : {}),
    ...(options.exercise ? { exercise: options.exercise } : {}),
  };
  const findings = [];
  const steps = [];
  const request = { req: { headers: { authorization: 'Bearer fixture-user' } },
    // The target shapes are fixtures: the club/PRO-training suite drives a synthetic
    // GROUP_TRAINING exercise, the Patriots suite drives an already-resolved EXISTING_GAME
    // (whose direction must stay the one the server resolved), and the independent-limits
    // suite passes a fully-formed eventTarget. Everything else keeps the plain
    // create-game target merge.
    payload: { target: options.eventTarget || (options.groupExercise
      ? { targetKind: "GROUP_TRAINING", exerciseId: options.groupExercise.id }
      : options.target?.targetKind === 'EXISTING_GAME' ? options.target : { ...target, ...options.target }),
      subscriptionIds: options.ids === null ? undefined : options.ids || subscriptions.map(row => row.subscriptionId) } };
  // entry/final return `msg`; the router returns one message per output port.
  let message = scope.entry(request, host, { warn() {} });
  for (let hop = 0; hop < 200; hop++) {
    const ctx = message._subscriptionPricePreview;
    assert.ok(ctx, `Preview lost its state machine at hop ${hop}`);
    steps.push(ctx.step);
    if (ctx.step === 'residency_context') {
      assert.equal(message.method,'POST');
      assert.equal(message.url,'https://padlhub.su/api/internal/subscriptions/residency-booking-refresh');
      const evidence=options.residencyContext(ctx.residencyPending);
      message={...message,payload:evidence,statusCode:200,responseUrl:message.url};
      findings.push({residencyRead:true});
    }
    else if (ctx.step === 'profile') message = { ...message, statusCode: 200, payload: { id: actor } };
    else if (ctx.step === 'evaluate') {
      const decided = evaluate(message._managedSubscriptionPolicyInput);
      findings.push({ input: message._managedSubscriptionPolicyInput, decision: decided });
      message = { ...message, _managedSubscriptionPolicyDecision: decided };
    } else if (provider[ctx.step]) {
      // Mongo reads carry no HTTP status; provider reads must look successful.
      const database = ['metadata', 'catalog', 'operations'].includes(ctx.step);
      message = { ...message, payload: provider[ctx.step], ...(database ? {} : { statusCode: 200 }) };
    }
    const next = routerOutputs(scope, host, message);
    if (next === undefined) return finish(scope.final(message, host, { warn() {} }), findings, scope, steps);
    // The quote loop marks the batch complete (`done` without `error`) and only
    // then emits the collected quotes; `final` is what strips the preview state.
    if (next._subscriptionPricePreview.done && !next._subscriptionPricePreview.error) {
      return finish(scope.final({ ...next, _subscriptionPricePreview: { ...next._subscriptionPricePreview, step: 'complete' } },
        host, { warn() {} }), findings, scope, steps);
    }
    message = next;
  }
  throw new Error('Preview state machine did not terminate');
}
const finish = (message, findings, scope, steps) => ({ statusCode: message.statusCode,
  quotes: message.payload?.quotes || [], error: message.payload?.error?.code, findings, scope, steps });
const soleQuote = result => {
  assert.equal(result.error, undefined, `Preview failed: ${result.error}`);
  assert.equal(result.quotes.length, 1);
  return result.quotes[0];
};

test('the preview node scope is bound to the shared resolver, not a local rule copy', requiresResolver, () => {
  assert.match(router, /canonical\.resolveLk1Rule\(/);
  assert.match(router, /owned, stationId/);
  assert.match(router, /planRules/);
  assert.match(router, /canonical\.lk1ReadStationExclusions/);
  assert.doesNotMatch(router, /lk1PolicyKey|lk1DesiredPolicy/);
  // The only local rule knowledge left is the guarded HUB-only legacy fallback.
  assert.equal((router.match(/canonical\.lk1Config\(owned, stationId\)/g) || []).length, 1);
  // The node scope receives the resolver as a generated declaration, not as a
  // `canonical.*` property copy, and it is the resolver the contract names.
  const scope = preview({ subscriptions: [subscription(RA)], planProducts: [RA] }).scope;
  assert.equal(typeof scope.canonical.resolveLk1Rule, 'function');
  const hub = scope.canonical.resolveLk1Rule({ owned: [{ productId: HUB_PRODUCT_ID }] });
  assert.equal(hub.matched, true);
  assert.equal(hub.legacy, false);
  assert.equal(hub.source, 'HUB');
  assert.equal(hub.rule.productId, HUB_PRODUCT_ID);
  const plan = scope.canonical.resolveLk1Rule({ owned: [{ productId: RA, purchaseDate: `${PLAN_FROM}T00:00:00` }],
    planRules: planRulesGlobal([{ productId: RA, planKey: 'ra' }]) });
  assert.equal(plan.source, 'PLAN');
  assert.equal(plan.productId, RA);
  assert.equal(plan.enforceFrom, PLAN_FROM);
  assert.equal(plan.legacy, false);
});

test('plan product sold on the boundary is quoted from the plan rule', requiresResolver, () => {
  const quote = soleQuote(preview({ subscriptions: [subscription(RA)], planProducts: [RA] }));
  assert.equal(quote.status, 'AVAILABLE');
  assert.deepEqual([quote.freeMinutes, quote.paidMinutes], [60, 30]);
  assert.equal(quote.reasonCode, null);
});

test('plan product sold before the boundary keeps legacy behaviour', requiresResolver, () => {
  const quote = soleQuote(preview({ subscriptions: [subscription(RA, { purchaseDate: '2026-08-31T20:00:00' })],
    planProducts: [RA] }));
  assert.equal(quote.amountMinor, 0);
  assert.equal(quote.freeMinutes, 90);
  assert.equal(quote.reasonCode, null);
});

test('a product without a rule is never discounted and never stopped', requiresResolver, () => {
  // The resolver decides the contour, so an unrecognised product must come back
  // as an untouched legacy subscription rather than an error.
  const { scope } = previewScope({ planRows: [{ productId: RA, planKey: 'ra' }] });
  const configured = scope.canonical.resolveLk1Rule({ owned: [{ productId: UNKNOWN, purchaseDate: `${PLAN_FROM}T00:00:00` }],
    planRules: planRulesGlobal([{ productId: RA, planKey: 'ra' }]) });
  assert.equal(configured.matched, false);
  assert.equal(configured.code, undefined);
  // A subscription the provider cannot serve is quoted as legacy/unavailable
  // without consulting the managed evaluator at all.
  const legacy = preview({ subscriptions: [subscription(HUB_PRODUCT_ID, { expirationDate: '2026-01-01' })],
    planProducts: [RA] });
  assert.equal(soleQuote(legacy).status, 'UNAVAILABLE');
  assert.equal(soleQuote(legacy).amountMinor, null);
  assert.equal(legacy.findings.length, 0);
  assert.equal(legacy.statusCode, 200);
});

test('the plan discount is the rule number, not a hardcoded half', requiresResolver, () => {
  const rows = planRulesGlobal([{ productId: RA, planKey: 'ra' }]);
  rows.rules[0].gameOverageDiscountPercent = 45;
  const [finding] = preview({ subscriptions: [subscription(RA)], planProducts: [RA], planRules: rows }).findings;
  assert.equal(finding.input.lk1Policy.gameOverageDiscountPercent, 45);
  assert.equal(finding.input.lk1ProductBinding.policyProductId, RA);
  assert.equal(finding.input.lk1ProductBinding.ownedProductId, RA);
});

test('the quote equals the evaluator decision the write path commits', requiresResolver, () => {
  const result = preview({ subscriptions: [subscription(RA)], planProducts: [RA] });
  const quote = soleQuote(result);
  const [finding] = result.findings;
  assert.equal(finding.decision.eligible, true);
  assert.equal(quote.amountMinor, finding.decision.benefit.finalPriceMinor);
  assert.equal(quote.freeMinutes, finding.decision.gameMinutes.freeMinutes);
  assert.equal(quote.paidMinutes, finding.decision.gameMinutes.paidOverageMinutes);
  assert.equal(finding.decision.subscriptionVisitCount, 1);
  assert.equal(finding.decision.benefit.kind, 'PARTIAL_PRICE_PERCENT_DISCOUNT');
  assert.equal(finding.decision.benefit.partialPriceCalculation.percentageDiscountMinor,
    Math.floor(Math.floor(70000 * 30 / 90) * policy.gameOverageDiscountPercent / 100));
});

test('Patriots existing game preview uses the resolved 6181/2349 scope and matches the decision', requiresResolver, () => {
  const gameId = uuid(30);
  const exerciseId = uuid(31);
  const owned = subscription(PATRIOTS, { visitsLeft: 30,
    availableTypes: [{ id: 2349 }], availableDirections: [{ id: 6181 }] });
  const game = { id: gameId, booking: { date: '2099-09-21', timeFrom: '07:00', timeTo: '08:30',
    studioId: station, roomId: room, masterServiceId: master, subServiceIds: [service] },
    metadata: { splitPayment: { enabled: true, vivaExerciseId: exerciseId } } };
  const exercise = { id: exerciseId, studioId: station, roomId: room, directionId: 6181, typeId: 2349,
    timeFrom: startsAt, timeTo: '2099-09-21T08:30:00+03:00', availableClientSubscriptions: [owned] };
  const wrappedEvaluator = 'if (Object.prototype.hasOwnProperty.call(msg._managedSubscriptionPolicyInput || {}, "lk1Policy")) {\n'
    + `  return (() => {\n${evaluator}\n})();\n}\nreturn msg;`;
  const wrapped = makeComposition(previewSources(syntheticFlow({ body: syntheticBody,
    evaluatorSource: wrappedEvaluator, initialize: hubTransition().initialize }),
  { pins: { ...syntheticPins(syntheticBody), evaluator: sha(wrappedEvaluator) } }));
  for (const layout of [{}, { composition: wrapped, evaluatorBody: wrappedEvaluator }]) {
    const result = preview({ ...layout, subscriptions: [owned],
      planRules: planRulesGlobal([{ productId: PATRIOTS, planKey: 'patriots' }]),
      target: { targetKind: 'EXISTING_GAME', gameId, startsAt, durationMinutes: 90 }, game, exercise });
    const quote = soleQuote(result);
    const [finding] = result.findings;
    assert.equal(quote.status, 'AVAILABLE');
    assert.equal(finding.input.target.externalEventTypeId, 'viva:direction:6181:type:2349');
    assert.equal(finding.decision.eligible, true);
    assert.equal(quote.amountMinor, finding.decision.benefit.finalPriceMinor);
    assert.deepEqual([quote.freeMinutes, quote.paidMinutes], [60, 30]);
  }

  const wrongType = preview({ subscriptions: [owned],
    planRules: planRulesGlobal([{ productId: PATRIOTS, planKey: 'patriots' }]),
    target: { targetKind: 'EXISTING_GAME', gameId, startsAt, durationMinutes: 90 },
    game, exercise: { ...exercise, directionId: 4588 } });
  assert.equal(soleQuote(wrongType).status, 'UNAVAILABLE');
  assert.equal(soleQuote(wrongType).reasonCode, 'EVENT_NOT_INCLUDED');
  assert.equal(wrongType.findings.length, 0);
});

test('an older booking or evaluator generation cannot gain Patriots club-game scope through preview', requiresResolver, () => {
  const mapping = 'if (typeId === 2349 && directionId === 6181) return "open_game";';
  assert.ok(syntheticBody.includes(mapping));
  const olderBody = syntheticBody.replace(mapping, '');
  const older = makeComposition(previewSources(syntheticFlow({ body: olderBody,
    initialize: hubTransition().initialize }), { pins: syntheticPins(olderBody) }));
  const evaluatorLayouts = ['return msg;',
    'if (Object.prototype.hasOwnProperty.call(msg._managedSubscriptionPolicyInput || {}, "lk1Policy")) {\n'
      + '  return (() => {\nreturn msg;\n})();\n}\nconst PATRIOTS_DISCOUNT_EVENTS = {};\nreturn msg;'];
  const olderPolicies = evaluatorLayouts.map(body => makeComposition(previewSources(syntheticFlow({ body: syntheticBody,
    evaluatorSource: body, initialize: hubTransition().initialize }),
    { pins: { ...syntheticPins(syntheticBody), evaluator: sha(body) } })));
  const gameId = uuid(30), exerciseId = uuid(31);
  const owned = subscription(PATRIOTS, { visitsLeft: 30,
    availableTypes: [{ id: 2349 }], availableDirections: [{ id: 6181 }] });
  const game = { id: gameId, booking: { date: '2099-09-21', timeFrom: '07:00', timeTo: '08:30',
    studioId: station, roomId: room, masterServiceId: master, subServiceIds: [service] },
    metadata: { splitPayment: { enabled: true, vivaExerciseId: exerciseId } } };
  const exercise = { id: exerciseId, name: 'Патриоты игра', studioId: station, roomId: room, directionId: 6181, typeId: 2349,
    timeFrom: startsAt, timeTo: '2099-09-21T08:30:00+03:00', availableClientSubscriptions: [owned] };
  for (const generation of [older, ...olderPolicies]) {
    const result = preview({ composition: generation, subscriptions: [owned], planRules: null,
      target: { targetKind: 'EXISTING_GAME', gameId, startsAt, durationMinutes: 90 }, game, exercise });
    assert.equal(soleQuote(result).status, 'UNAVAILABLE');
    assert.equal(soleQuote(result).reasonCode, 'SUBSCRIPTION_NOT_OWNED_OR_UNAVAILABLE');
    assert.equal(result.findings.length, 0);
  }
});

test('four and five active bookings stay bookable at the discount, without a visit', requiresResolver, () => {
  for (const count of [4, 5]) {
    const active = Array.from({ length: count }, (_, index) => ({ id: uuid(100 + index),
      clientSubscriptionId: uuid(20), paymentType: 'SUBSCRIPTION',
      exerciseDate: '2099-09-22T07:00:00+03:00', timeFrom: '2099-09-22T07:00:00+03:00',
      timeTo: '2099-09-22T08:00:00+03:00', exerciseId: uuid(200 + index),
      exerciseType: { id: 1613 }, exerciseDirection: { id: 4588 } }));
    const result = preview({ subscriptions: [subscription(RA)], planProducts: [RA], active });
    const quote = soleQuote(result);
    const [finding] = result.findings;
    assert.equal(quote.status, 'AVAILABLE');
    assert.equal(quote.amountMinor, finding.decision.benefit.finalPriceMinor);
    assert.deepEqual([quote.freeMinutes, quote.paidMinutes], [0, 90]);
    assert.equal(finding.decision.aboveActiveLimit, true);
    assert.equal(finding.decision.subscriptionVisitCount, 0);
    assert.equal(finding.decision.benefit.kind, 'PERCENT_DISCOUNT');
    assert.equal(finding.decision.gameMinutes.freeMinutes, 0);
    assert.equal(finding.decision.gameMinutes.paidOverageMinutes, 90);
    assert.equal(finding.input.usage.activeServices, count);
  }
});

test('three active bookings still receive the free hour and consume one visit', requiresResolver, () => {
  const active = Array.from({ length: 3 }, (_, index) => ({ id: uuid(120 + index),
    clientSubscriptionId: uuid(20), paymentType: 'SUBSCRIPTION',
    exerciseDate: '2099-09-22T07:00:00+03:00', timeFrom: '2099-09-22T07:00:00+03:00',
    timeTo: '2099-09-22T08:00:00+03:00', exerciseId: uuid(220 + index),
    exerciseType: { id: 1613 }, exerciseDirection: { id: 4588 } }));
  const result = preview({ subscriptions: [subscription(RA)], planProducts: [RA], active });
  const quote = soleQuote(result);
  const [finding] = result.findings;
  assert.equal(finding.decision.aboveActiveLimit, false);
  assert.equal(finding.decision.subscriptionVisitCount, 1);
  assert.equal(quote.amountMinor, finding.decision.benefit.finalPriceMinor);
  assert.deepEqual([quote.freeMinutes, quote.paidMinutes],
    [finding.decision.gameMinutes.freeMinutes, finding.decision.gameMinutes.paidOverageMinutes]);
});

test('the HUB product stays on without a sale-date gate', requiresResolver, () => {
  const result = preview({ subscriptions: [subscription(HUB_PRODUCT_ID, { purchaseDate: '2026-08-15T09:00:00' })] });
  const quote = soleQuote(result);
  assert.equal(quote.status, 'AVAILABLE');
  assert.equal(quote.amountMinor, result.findings[0].decision.benefit.finalPriceMinor);
  assert.equal(result.findings[0].decision.benefit.kind, 'PARTIAL_PRICE_PERCENT_DISCOUNT');
  assert.equal(result.findings[0].decision.aboveActiveLimit, false);
});

test('fail-closed: an unprovable sale date stops the whole batch', requiresResolver, () => {
  for (const extra of [{ purchaseDate: undefined }, { purchaseDate: 'not-a-date' },
    { purchaseDate: '2026-09-05T10:00:00', purchaseAt: '2026-08-31T10:00:00' }]) {
    // The sale date is proven while the selected product is resolved, so the
    // refusal happens before any quote can be advertised.
    assert.throws(() => preview({ subscriptions: [subscription(RA, extra)], planProducts: [RA] }),
      /SUBSCRIPTION_PURCHASE_DATE_UNRESOLVED/);
  }
});

test('fail-closed: a malformed plan-rules global is an invalid-rule stop', requiresResolver, () => {
  const malformed = { formatVersion: 1, rules: [{ ...planRule(RA, 'ra'), surplus: 1 }] };
  assert.throws(() => preview({ subscriptions: [subscription(RA)], planProducts: [RA], planRules: malformed }),
    /LK1_PLAN_RULES_INVALID/);
});

test('an absent plan-rules global leaves plan products legacy, without an error', requiresResolver, () => {
  for (const planRules of [null, '']) {
    const result = preview({ subscriptions: [subscription(RA)], planProducts: [RA], planRules });
    const quote = soleQuote(result);
    assert.equal(quote.amountMinor, 0);
    assert.equal(quote.reasonCode, null);
  }
});

test('promo products follow the same Viva sale date rule', requiresResolver, () => {
  // D2: a promo pass uses purchaseDate/purchaseAt exactly like the other plan
  // products, so a sale on the boundary is managed and an earlier one is not.
  const current = preview({ subscriptions: [subscription(PROMO)], planProducts: [PROMO] });
  assert.equal(soleQuote(current).status, 'AVAILABLE');
  assert.equal(current.findings.length, 1);
  // A pre-boundary promo sale is not managed. The preview's legacy branch still
  // needs the legacy plan-name resolver to advertise a place; that limitation is
  // reported as NEEDS_DECISION, because the resolver contour itself is correct.
  const { scope } = previewScope({ planRows: [{ productId: PROMO, planKey: 'promo_academy' }] });
  const beforeBoundary = scope.canonical.resolveLk1Rule({ owned: [subscription(PROMO, { purchaseDate: '2026-08-31T23:30:00' })],
    planRules: planRulesGlobal([{ productId: PROMO, planKey: 'promo_academy' }]) });
  assert.equal(beforeBoundary.matched, true);
  assert.equal(beforeBoundary.legacy, true);
  assert.equal(beforeBoundary.rule, undefined);
});

test('the resolver accepts the JSON-encoded global and prioritises the plan product', requiresResolver, () => {
  const encoded = JSON.stringify(planRulesGlobal([{ productId: FRIENDSHIP, planKey: 'friendship' }]));
  const result = preview({ subscriptions: [subscription(FRIENDSHIP)], planProducts: [FRIENDSHIP], planRules: encoded });
  assert.equal(soleQuote(result).status, 'AVAILABLE');
});

test('the preview keeps the evaluator binding and usage scope the write path uses', requiresResolver, () => {
  const result = preview({ subscriptions: [subscription(RA)], planProducts: [RA] });
  const [finding] = result.findings;
  assert.deepEqual({ ...finding.input.lk1ProductBinding }, { policyProductId: RA, ownedProductId: RA,
    clientSubscriptionId: uuid(20) });
  assert.equal(finding.input.usage.activeServiceScope, 'SUBSCRIPTION_BENEFIT_ONLY');
  assert.equal(finding.input.usage.dailyBucketLocalDate, startsAt.slice(0, 10));
  assert.equal(finding.input.target.resolutionSource, 'SERVER');
  assert.equal(finding.input.target.category, 'GAME');
  assert.equal(finding.input.action, 'CREATE_GAME');
  for (const field of RULE_FIELDS) {
    assert.equal(finding.input.lk1Policy[field], policy[field]);
    assert.equal(Object.keys(finding.input.lk1Policy).includes('productId'), false);
  }
});

test('every preview transport step is a read', requiresResolver, () => {
  assert.doesNotMatch(router, /insertOne|updateOne|\/split\/create|global\.set/);
  assert.match(router, /\[0-9a-f\]\{8\}-\[0-9a-f\]\{4\}/);
});

test('the release composition embeds the resolver inside the canonical closure', requiresResolver, () => {
  // The generated node must be executable exactly as Node-RED compiles it.
  new Function('msg', 'node', 'env', 'global', composed.router);
  const open = composition.canonicalPrefix.indexOf('const canonical = (() => {');
  const close = composition.canonicalPrefix.lastIndexOf('return {');
  assert.ok(open >= 0 && close > open, 'The canonical helper closure must be an IIFE');
  const body = composition.canonicalPrefix.slice(open, close);
  // Inside the closure, not in a sibling IIFE: the resolver needs the closure's
  // date and product helpers, which are const declarations of that same scope.
  assert.ok(body.includes('function resolveLk1Rule'), 'resolveLk1Rule must be declared inside the closure');
  assert.ok(body.includes('function normalizePlanRules'), 'normalizePlanRules must be declared inside the closure');
  assert.ok(body.includes('const LK1_PLAN_RULES_GLOBAL'), 'The resolver must own its global name constant');
  assert.equal(composed.router.split('function resolveLk1Rule').length - 1, 1, 'The resolver must be embedded once');
  assert.equal(composed.router.split('const lk1ReadBoundPolicy').length - 1, 1, 'The policy reader must be embedded once');
  assert.equal(composed.router.split('const lk1PlanRulesGlobal').length - 1, 1, 'The global accessor must be embedded once');
  // The router calls them through `canonical.*`, so they must be on the closure.
  assert.ok(composition.canonicalPrefix.slice(close).includes('resolveLk1Rule'));
  assert.ok(composition.canonicalPrefix.slice(close).includes('lk1PlanRulesGlobal'));
  assert.ok(composed.router.includes(`global.get(${JSON.stringify(PLAN_RULES_GLOBAL)})`));
  const { scope } = previewScope({ planRows: [{ productId: RA, planKey: 'ra' }] });
  for (const name of ['resolveLk1Rule', 'normalizePlanRules', 'lk1PlanRulesGlobal', 'lk1ReadBoundPolicy']) {
    assert.equal(typeof scope.canonical[name], 'function', `canonical.${name} must be callable`);
  }
  // The embedded resolver really decides both cohorts inside the composed scope.
  const hub = scope.canonical.resolveLk1Rule({ owned: [{ productId: HUB_PRODUCT_ID }] });
  assert.equal(hub.source, 'HUB');
  assert.equal(hub.matched, true);
  assert.equal(hub.legacy, false);
  const plan = scope.canonical.resolveLk1Rule({ owned: [{ productId: RA, purchaseDate: `${PLAN_FROM}T00:00:00` }] });
  assert.equal(plan.source, 'PLAN');
  assert.equal(plan.legacy, false);
  assert.equal(plan.productId, RA);
});

// The PRO-training quote exclusion may only travel with a booking body that really carries
// the refusal: a preview that hides the price while the write path still grants the benefit
// would leave the discount bookable. An unguarded body therefore composes an inert predicate.
test('the PRO-training quote exclusion follows the booking guard, never precedes it', requiresResolver, () => {
  const inert = previewScope().scope;
  assert.equal(typeof inert.canonical.isProTrainingExercise, 'function');
  assert.equal(inert.canonical.isProTrainingExercise({ direction: { id: 5507, name: 'Тренировка ПРО уровень C/C+' } }), false,
    'an unguarded booking body must not suppress any quote');

  const guardedBody = `${syntheticBody}\n// PRO_TRAINING_SUBSCRIPTION_UNAVAILABLE`;
  const guarded = previewSources(syntheticFlow({ body: guardedBody, initialize: hubTransition().initialize }),
    { pins: syntheticPins(guardedBody) });
  assert.ok(guarded.router.includes('const PRO_TRAINING_DIRECTION_IDS = Object.freeze([5502, 5503, 5504, 5505, 5506, 5507]);'),
    'a guarded booking body must carry the reviewed module');
  const prefix = guarded.router.slice(0, guarded.router.indexOf('\nconst pricing'));
  const canonical = new Function('global', `${prefix}\nreturn canonical;`)({ get: () => null });
  assert.equal(canonical.isProTrainingExercise({ direction: { id: 5507, name: 'Тренировка ПРО уровень C/C+' } }), true);
  assert.equal(canonical.isProTrainingExercise({ direction: { id: 3108, name: 'Первая пробная тренировка' } }), false);
  assert.equal(canonical.isProTrainingExercise({ direction: { id: 9999, name: 'Аренда со скидкой - Профсоюзная' } }), false);
});

test('the composition injects the reader and accessor the installed body lacks', requiresResolver, () => {
  // A generation whose helper closure no longer carries the policy reader (for
  // example because lk1Config moved to the resolver) still has to get one.
  const body = bookingBody({ base: helperWithoutConfig, config: '() => ({ matched: false })' });
  const composedWithoutReader = previewSources(syntheticFlow({ body, initialize: hubTransition().initialize }),
    { pins: syntheticPins(body) });
  const prefix = composedWithoutReader.router.slice(0, composedWithoutReader.router.indexOf('\nconst pricing'));
  assert.equal(prefix.split('const lk1ReadBoundPolicy').length - 1, 1);
  assert.equal(prefix.split('const lk1PlanRulesGlobal').length - 1, 1);
  new Function('msg', 'node', 'env', 'global', composedWithoutReader.router);
  // Without an installed policy the composition must refuse instead of shipping a
  // reader that can never match.
  assert.throws(() => previewSources(syntheticFlow({ body, initialize: '' }), { pins: syntheticPins(body) }),
    /no lk1DesiredPolicy initializer/);
});

test('the composition refuses an unreviewed installed generation', requiresResolver, () => {
  assert.throws(() => previewSources(syntheticFlow({ body: syntheticBody, initialize: hubTransition().initialize })),
    /Price preview canonical booking source changed: actual [0-9a-f]{64}, expected [0-9a-f]{64}/);
  const stale = syntheticPins(syntheticBody);
  assert.throws(() => previewSources(syntheticFlow({ body: syntheticBody, initialize: hubTransition().initialize }),
    { pins: { ...stale, evaluator: '0'.repeat(64) } }),
  /Price preview canonical evaluator source changed: actual [0-9a-f]{64}, expected 0{64}/);
});

test('the composition reviews exactly the four pinned source texts', requiresResolver, () => {
  assert.deepEqual(Object.keys(PREVIEW_CANONICAL_SOURCE_SHA256).sort(), ['booking', 'evaluator', 'join', 'pricing']);
  for (const [label, digest] of Object.entries(PREVIEW_CANONICAL_SOURCE_SHA256)) {
    assert.match(digest, /^[0-9a-f]{64}$/, `${label} pin must be a sha256`);
  }
  const stale = syntheticPins(syntheticBody);
  assert.equal(PREVIEW_CANONICAL_SOURCE_SHA256.booking === stale.booking, false,
    'The default pin still points at the installed generation, not at this synthetic body');
});

// Regression, production incident 2026-09-15: the released preview body defined
// the event-route helpers inside the canonical closure but did not publish them,
// so the router's first guard (`typeof canonical.identityMoneyOwned !== 'function'`)
// answered every group-training and tournament quote with 503
// `GROUP_DISCOUNT_BACKEND_NOT_READY` / `TOURNAMENT_DISCOUNT_BACKEND_NOT_READY`.
test('the composed closure publishes every helper the event route calls', requiresResolver, () => {
  const prefix = composed.router.slice(0, composed.router.indexOf('\nconst pricing'));
  const scope = new Function('global', `${prefix}\nreturn canonical;`)({ get: () => null });
  for (const name of ['identityMoneyOwned', 'lk1LifecycleInstant', 'managedExternalEventTypeId']) {
    assert.equal(typeof scope[name], 'function', `canonical.${name} must be callable in the preview node`);
  }
  // The guard the router runs first: every group/tournament quote depends on it.
  assert.equal(typeof scope.identityMoneyOwned !== 'function', false);
  assert.deepEqual(canonicalReferences(router).filter(name => !(name in scope)), []);
});

test('the composition fails closed when a referenced helper is not published', () => {
  const exported = ['isObj', 'identityOwned'];
  assert.deepEqual(canonicalReferences('canonical.isObj(x); canonical.identityOwned(y); canonical.isObj(z);'),
    ['isObj', 'identityOwned']);
  assert.doesNotThrow(() => assertCanonicalExports('canonical.isObj(x);', exported));
  assert.throws(() => assertCanonicalExports('canonical.identityMoneyOwned(a);', exported),
    /canonical closure is missing referenced helpers: identityMoneyOwned/);
  // The router of the released generation reaches all three helpers; dropping any
  // of them from the closure return object is what production hit.
  const referenced = canonicalReferences(router);
  for (const name of ['identityMoneyOwned', 'lk1LifecycleInstant', 'managedExternalEventTypeId']) {
    assert.ok(referenced.includes(name), `the router must still reach canonical.${name}`);
  }
});

test('the composition publishes the helpers as named exports of the closure', requiresResolver, () => {
  for (const name of ['identityMoneyOwned', 'lk1LifecycleInstant', 'managedExternalEventTypeId']) {
    assert.ok(composed.exportedNames.includes(name), `${name} must be named in the closure return object`);
  }
});

test('an excluded station prices the pre-rollout plan, not the managed contour', requiresResolver, () => {
  // The owner decision of 2026-09-18: the Sirius club keeps the pre-rollout behaviour for
  // the friendship product it sells. The station travels through the composed router, so the
  // preview prices that pair from the plan instead of the managed discount — and the same
  // instance at any other station keeps the managed verdict.
  const rows = planRulesGlobal([{ productId: FRIENDSHIP, planKey: 'friendship' }]);
  const managed = soleQuote(preview({ subscriptions: [subscription(FRIENDSHIP)],
    planProducts: [FRIENDSHIP], planRules: rows }));
  const excluded = soleQuote(preview({ subscriptions: [subscription(FRIENDSHIP)],
    planProducts: [FRIENDSHIP], planRules: rows,
    stationExclusions: { formatVersion: 1, exclusions: [{ stationId: station, productIds: [FRIENDSHIP] }] } }));
  // Managed: the free hour of the day plus the configured discount on the paid minutes.
  assert.equal(managed.status, 'AVAILABLE');
  assert.equal(managed.freeMinutes, policy.freeGameMinutesPerDay);
  assert.equal(managed.paidMinutes, target.durationMinutes - policy.freeGameMinutesPerDay);
  assert.ok(managed.amountMinor > 0);
  // Excluded: the subscription carries the whole game, exactly as before the contour.
  assert.equal(excluded.status, 'AVAILABLE');
  assert.equal(excluded.amountMinor, 0);
  assert.equal(excluded.freeMinutes, target.durationMinutes);
  assert.equal(excluded.paidMinutes, 0);
  // The exclusion is scoped to the pair: another station keeps the managed verdict.
  const otherStation = soleQuote(preview({ subscriptions: [subscription(FRIENDSHIP)],
    planProducts: [FRIENDSHIP], planRules: rows,
    stationExclusions: { formatVersion: 1, exclusions: [{ stationId: uuid(9), productIds: [FRIENDSHIP] }] } }));
  // The quote is time-stamped per evaluation, so the priced verdict is compared field by field.
  const priced = quote => ({ status: quote.status, basePriceMinor: quote.basePriceMinor,
    amountMinor: quote.amountMinor, freeMinutes: quote.freeMinutes, paidMinutes: quote.paidMinutes,
    subscriptionId: quote.subscriptionId, selectionKey: quote.selectionKey });
  assert.deepEqual(priced(otherStation), priced(managed));
  // And another product at the excluded station keeps its rule.
  const bothRows = planRulesGlobal([{ productId: FRIENDSHIP, planKey: 'friendship' },
    { productId: RA, planKey: 'ra' }]);
  const otherProduct = soleQuote(preview({ subscriptions: [subscription(RA)], planProducts: [RA], planRules: bothRows,
    stationExclusions: { formatVersion: 1, exclusions: [{ stationId: station, productIds: [FRIENDSHIP] }] } }));
  assert.equal(otherProduct.status, 'AVAILABLE');
  assert.equal(otherProduct.amountMinor, managed.amountMinor);
});


test('an owned instance missing metadata cannot disable the healthy instance, in either order', requiresResolver, () => {
  const a = subscription(HUB_PRODUCT_ID, { subscriptionId: uuid(20) });
  const b = subscription(HUB_PRODUCT_ID, { subscriptionId: uuid(21) });
  const metadata = [{ _id: JSON.stringify(['instance', 'iSkq6G', actor, a.subscriptionId]),
    kind: 'instance', tenantKey: 'iSkq6G', actorClientId: actor, subscriptionId: a.subscriptionId, productId: HUB_PRODUCT_ID }];
  for (const subscriptions of [[a, b], [b, a]]) {
    const result = preview({ subscriptions, instances: metadata });
    assert.equal(result.statusCode, 200);
    assert.equal(result.quotes.length, 2);
    assert.equal(result.quotes.find(q => q.subscriptionId === a.subscriptionId).status, 'AVAILABLE');
    const unavailable = result.quotes.find(q => q.subscriptionId === b.subscriptionId);
    assert.equal(unavailable.status, 'UNAVAILABLE');
    assert.equal(unavailable.amountMinor, null);
    assert.equal(unavailable.reasonCode, 'SUBSCRIPTION_PRODUCT_CURRENT_STATE_UNAVAILABLE');
    assert.equal(unavailable.basePriceMinor, result.quotes[0].basePriceMinor);
  }
  const exercise = { id: uuid(90), typeId: 605, directionId: 3108, studioId: station, roomId: room,
    timeFrom: startsAt, timeTo: '2099-09-21T08:30:00+03:00', availableClientSubscriptions: [a, b] };
  const event = preview({ subscriptions: [b, a], instances: metadata, exercise,
    eventTarget: { targetKind: 'GROUP_TRAINING', exerciseId: exercise.id } });
  assert.equal(event.statusCode, 200);
  assert.equal(event.quotes.find(q => q.subscriptionId === a.subscriptionId).status, 'AVAILABLE');
  const unavailableEvent = event.quotes.find(q => q.subscriptionId === b.subscriptionId);
  assert.equal(unavailableEvent.status, 'UNAVAILABLE');
  assert.equal(unavailableEvent.amountMinor, null);
  assert.equal(unavailableEvent.basePriceMinor, 600000);
});

test('contradictory metadata stays a whole-request refusal', requiresResolver, () => {
  const a = subscription(HUB_PRODUCT_ID);
  const row = { _id: JSON.stringify(['instance', 'iSkq6G', actor, a.subscriptionId]), kind: 'instance',
    tenantKey: 'iSkq6G', actorClientId: actor, subscriptionId: a.subscriptionId, productId: HUB_PRODUCT_ID };
  for (const delta of [{ actorClientId: uuid(999) }, { tenantKey: 'foreign' }, { invalid: true }, { productId: RA }]) {
    assert.throws(() => preview({ instances: [{ ...row, ...delta }] }), /SUBSCRIPTION_PRODUCT_CURRENT_STATE_UNAVAILABLE/);
  }
  assert.throws(() => preview({ instances: [row, row] }), /SUBSCRIPTION_PRODUCT_CURRENT_STATE_UNAVAILABLE/);
});

test('conflicting provider product aliases fail globally even when metadata is absent', requiresResolver, () => {
  const a = subscription(HUB_PRODUCT_ID, { subscriptionId: uuid(20) });
  const b = subscription(HUB_PRODUCT_ID, { subscriptionId: uuid(21), templateId: RA });
  const metadata = [{ _id: JSON.stringify(['instance', 'iSkq6G', actor, a.subscriptionId]),
    kind: 'instance', tenantKey: 'iSkq6G', actorClientId: actor, subscriptionId: a.subscriptionId, productId: HUB_PRODUCT_ID }];
  for (const subscriptions of [[a, b], [b, a]]) {
    assert.throws(() => preview({ subscriptions, instances: metadata }), /SUBSCRIPTION_PRODUCT_CURRENT_STATE_UNAVAILABLE/);
  }
});

test('generated event usage resolves RA and Academy provider-booking direction without ReferenceError', requiresResolver, () => {
  const academy = '9eb8a7a4-c195-492a-95e4-3fb82899ac10';
  for (const productId of [RA, academy]) {
    const sub = subscription(productId);
    const exercise = { id: uuid(90), typeId: 605, directionId: 3108, studioId: station, roomId: room,
      timeFrom: startsAt, timeTo: '2099-09-21T08:30:00+03:00', availableClientSubscriptions: [sub] };
    const booking = { id: uuid(91), clientSubscriptionId: sub.subscriptionId, paymentType: 'SUBSCRIPTION',
      exercise: { ...exercise, id: uuid(92) } };
    const result = preview({ subscriptions: [sub], planProducts: [productId], active: [booking], exercise,
      eventTarget: { targetKind: 'GROUP_TRAINING', exerciseId: exercise.id } });
    assert.equal(result.error, undefined);
    assert.equal(result.statusCode, 200);
    assert.equal(result.quotes[0].amountMinor, 300000, 'existing event uses the discount, not another free event');
    assert.equal(result.findings[0].input.usage.freeFirstEvent.usedEventsToday, 1);
    assert.equal(result.scope.canonical.exerciseDirectionId(exercise), 3108);
  }
});

const RA_PROMO_ID = '3b4806f1-6f9a-46df-a7d7-45075b4e7274';
const RA_TRIAL_ID = 'd91d1ddb-6837-4c21-b28f-57da9dae6c26';
const proGroupExercise = (extra = {}) => ({ id: uuid(60), type: { id: 605 },
  direction: { id: 5507, name: "Тренировка ПРО уровень C/C+" },
  studio: { id: station }, room: { id: room },
  timeFrom: startsAt, timeTo: '2099-09-21T08:00:00+03:00', availableClientSubscriptions: [], ...extra });
const expertGroupExercise = (extra = {}) => ({ ...proGroupExercise(), id: uuid(61),
  direction: { id: 7759, name: "Тренировка Эксперт уровень D+" }, ...extra });
const groupPreview = (productId = RA, extra = {}) => preview({ groupExercise: proGroupExercise(),
  subscriptions: [subscription(productId)], planProducts: [productId], ...extra });
const expertPreview = (productId = RA, extra = {}) => preview({ groupExercise: expertGroupExercise(),
  subscriptions: [subscription(productId)], planProducts: [productId], ...extra });

test('Expert monetary preview quotes 2750 from 5500 for RA/Academy and promo variants without a visit', () => {
  for (const productId of [RA, RA_PROMO_ID, RA_BOOST_PRODUCT_ID, ACADEMY, PROMO]) {
    for (const visitsLeft of [0, 40]) {
      const result = expertPreview(productId, { subscriptions: [subscription(productId, { visitsLeft })] });
      assert.equal(result.error, undefined);
      const q = soleQuote(result);
      assert.equal(q.status, 'AVAILABLE');
      assert.equal(q.amountMinor, 275000);
      assert.equal(q.discountPercent, 50);
      assert.equal(result.findings[0].decision.subscriptionVisitCount, 0);
    }
  }
});
test('Expert name fallback excludes the free first event just like a known direction', () => {
  const result = expertPreview(RA, { groupExercise: expertGroupExercise({ direction: { id: 9999, name: 'Тренировка Эксперт уровень C' } }) });
  assert.equal(soleQuote(result).amountMinor, 275000);
  assert.equal(result.findings[0].decision.subscriptionVisitCount, 0);
});
test('Expert preview omits other plans, legacy cohorts, station exclusions and unexpected percentages', () => {
  const rules = planRulesGlobal([{ productId: RA, planKey: 'ra' }]);
  const changed = structuredClone(rules); changed.rules[0].groupTrainingDiscountPercent = 100;
  for (const result of [expertPreview(FRIENDSHIP), expertPreview(UNKNOWN),
    expertPreview(RA, { subscriptions: [subscription(RA, { purchaseDate: '2026-08-31' })] }),
    expertPreview(RA, { planRules: changed }),
    expertPreview(RA, { stationExclusions: { formatVersion: 1, exclusions: [{ stationId: station, productIds: [RA] }] } })]) {
    assert.equal(result.error, undefined);
    assert.equal(result.quotes.length, 0);
  }
});
test('Expert preview never grants an available discount for expired or frozen subscriptions', () => {
  for (const extra of [{ expirationDate: '2026-09-01' }, { isFrozen: true }, { activationDate: null }]) {
    const result = expertPreview(RA, { subscriptions: [subscription(RA, extra)] });
    assert.ok(result.quotes.every(q => q.status !== 'AVAILABLE'));
  }
});

test('Expert remains 50 percent at the active cap and after an ordinary first-free event', () => {
  const active = Array.from({ length: 4 }, (_, i) => ({ id: uuid(100 + i),
    clientSubscriptionId: uuid(20), paymentType: 'SUBSCRIPTION',
    exerciseDate: '2099-09-22T07:00:00+03:00', timeFrom: '2099-09-22T07:00:00+03:00',
    timeTo: '2099-09-22T08:00:00+03:00', exerciseId: uuid(200 + i),
    exerciseType: { id: 605 }, exerciseDirection: { id: 1001 } }));
  const result = expertPreview(RA, { active });
  assert.equal(soleQuote(result).amountMinor, 275000);
  assert.equal(result.findings[0].decision.subscriptionVisitCount, 0);
  assert.equal(result.findings[0].decision.aboveActiveLimit, true);
});
test('a paid Expert booking leaves the first-free allowance for an ordinary training', () => {
  for (const direction of [{ id: 7759 }, { id: 9999, name: 'Тренировка Эксперт уровень C' }]) {
    const paidExpert = { id: uuid(99), clientSubscriptionId: uuid(20), paymentType: 'SUBSCRIPTION',
      exercise: expertGroupExercise({ direction, timeFrom: '2099-09-21T06:00:00+03:00', timeTo: '2099-09-21T07:00:00+03:00' }) };
    const result = expertPreview(RA, { groupExercise: expertGroupExercise({ direction: { id: 1001, name: 'Тренировка C' } }), history: [paidExpert] });
    assert.equal(soleQuote(result).amountMinor, 0);
    assert.equal(result.findings[0].decision.subscriptionVisitCount, 1);
  }
});
test('mixed Expert preview yields only RA/Academy monetary quotes', () => {
  const result = expertPreview(RA, { subscriptions: [subscription(RA),
    subscription(FRIENDSHIP, { subscriptionId: uuid(21) })], planProducts: [RA, FRIENDSHIP] });
  assert.equal(result.quotes.length, 1);
  assert.equal(result.quotes[0].subscriptionId, uuid(20));
  assert.equal(result.quotes[0].amountMinor, 275000);
});
test('a paid Expert durable operation leaves the next ordinary training first-free', () => {
  for (const direction of [{ id: 7759 }, { id: 9999, name: 'Тренировка Эксперт уровень C' }]) {
    const previous = expertPreview(RA, { groupExercise: expertGroupExercise({ direction }) });
    const prior = previous.findings[0];
    const operation = { tenantKey: 'iSkq6G', actorClientId: actor, clientSubscriptionId: uuid(20),
      serviceDate: '2099-09-21', category: 'group_training', managedAction: 'BOOK_GROUP_TRAINING',
      state: 'CONFIRMED', bookingId: uuid(80),
      lk1: { rule: { productId: RA }, target: prior.input.target, decision: prior.decision } };
    const result = expertPreview(RA, { groupExercise: expertGroupExercise({ direction: { id: 1001 } }), operations: [operation] });
    assert.equal(soleQuote(result).amountMinor, 0);
    assert.equal(result.findings[0].decision.subscriptionVisitCount, 1);
  }
});

test('PRO uses the ordinary first-free visit for РА and РАбуста, not the old 50% discount', () => {
  for (const productId of [RA, RA_BOOST_PRODUCT_ID]) {
    const result = groupPreview(productId);
    const q = soleQuote(result);
    assert.equal(q.status, 'AVAILABLE');
    assert.equal(q.amountMinor, 0);
    assert.equal(q.discountPercent, 100);
    assert.equal(result.findings[0].decision.subscriptionVisitCount, 1);
  }
});
test('PRO with an exhausted visit balance falls back to the configured 50 percent discount', () => {
  const result = groupPreview(RA, { subscriptions: [subscription(RA, { visitsLeft: 0 })] });
  assert.equal(soleQuote(result).amountMinor, 275000);
  assert.equal(result.findings[0].decision.subscriptionVisitCount, 0);
});
test('PRO names the RA trial week as a legacy subscription path without a managed discount', () => {
  const result = preview({ groupExercise: proGroupExercise(),
    subscriptions: [subscription(RA_TRIAL_ID)], planProducts: [] });
  assert.equal(result.error, undefined);
  assert.equal(result.quotes.length, 1);
  assert.equal(result.quotes[0].status, 'AVAILABLE');
  assert.equal(result.quotes[0].discountPercent, 0);
  assert.equal(result.quotes[0].amountMinor, result.quotes[0].basePriceMinor);
});
test('PRO refuses Academy, promo, and other plans outside the owner-named RA family', () => {
  for (const productId of [ACADEMY, PROMO, RA_PROMO_ID, FRIENDSHIP]) {
    const result = groupPreview(productId);
    assert.equal(result.error, undefined, productId);
    assert.equal(result.quotes.length, 0, productId);
  }
});
test('a PRO visit consumes the first-free allowance but Expert does not', () => {
  const first = groupPreview(RA);
  const prior = first.findings[0];
  const operation = { tenantKey: 'iSkq6G', actorClientId: actor, clientSubscriptionId: uuid(20),
    serviceDate: '2099-09-21', category: 'group_training', managedAction: 'BOOK_GROUP_TRAINING',
    state: 'CONFIRMED', bookingId: uuid(80),
    lk1: { rule: { productId: RA }, target: prior.input.target, decision: prior.decision } };
  const second = groupPreview(RA, { operations: [operation] });
  assert.equal(second.findings[0].decision.subscriptionVisitCount, 0);
  assert.equal(soleQuote(second).amountMinor, 275000);
  const expert = expertPreview(RA, { operations: [operation] });
  assert.equal(expert.findings[0].decision.subscriptionVisitCount, 0);
  assert.equal(soleQuote(expert).amountMinor, 275000);
});

test('composed Spanish-training preview exports the guard and returns no subscription benefits', () => {
  const body = guardedBody + '\n' + read('../lib/spanishTrainingExclusion.mjs').replace(/^export /gm, '')
    + '\n// SPANISH_TRAINING_SUBSCRIPTION_UNAVAILABLE';
  const composed = previewSources(syntheticFlow({ body, initialize: hubTransition().initialize }), { pins: syntheticPins(body) });
  const composition = makeComposition(composed);
  const exercise = expertGroupExercise({ direction: { id: 9999, name: 'ИНДИВИДУАЛЬНАЯ/СПЛИТ ТРЕНИРОВКА ИСПАНСКИЙ ТРЕНЕР 🇪🇸' } });
  const result = preview({ composition, groupExercise: exercise, subscriptions: [subscription(RA), subscription(FRIENDSHIP, { subscriptionId: uuid(21) })], planProducts: [RA, FRIENDSHIP] });
  assert.equal(result.statusCode, 200);
  assert.equal(result.error, undefined);
  assert.equal(result.quotes.length, 0);
  assert.equal(result.findings.length, 0, 'no allowance or free-first-event evaluation');
  assert.equal(result.scope.canonical.isSpanishTrainingExercise(exercise), true);
  assert.equal(result.scope.canonical.isSpanishTrainingExercise(expertGroupExercise()), false);
  assert.equal(soleQuote(expertPreview(RA, { composition })).amountMinor, 275000, 'Expert retains 50 percent');
  assert.equal(soleQuote(groupPreview(RA, { composition })).amountMinor, 0, 'PRO retains the ordinary first-free visit');
});

test('old booking generation cannot silently activate the Spanish-training preview exclusion', () => {
  const scope = composition.createScope({ get: () => null }, { warn() {} });
  assert.equal(scope.canonical.isSpanishTrainingExercise({ directionName: 'Индивидуальная/сплит тренировка Испанский тренер' }), false);
});

const residencyRouterBody=composeResidencyPreview(router);
const residencyComposition=makeComposition({...composed,router:composeResidencyPreview(composed.router)},residencyRouterBody.slice(residencyRouterBody.indexOf('// Diagnostic observer:')));
const residencyGlobals={subscriptions_residency_booking_enabled:true,subscriptions_runtime_environment:'PROD',
  subscriptions_runtime_api_base_url:'https://padlhub.su/api',subscriptions_runtime_context_integration_token:'fixture-token-'.repeat(4)};
test('residency advisory uses CUP with zero visits and never falls back to a local rule',()=>{
  // Keep the 90-minute fixture within one Moscow day even when CI runs late at night.
  const date=new Date(Date.now()+86400000).toISOString().slice(0,10)+'T12:00:00+03:00';
  const row=subscription(RESIDENCY_PRODUCT_ID,{visitsLeft:0});
  const result=preview({composition:residencyComposition,subscriptions:[row],globals:{...residencyGlobals,subscriptions_residency_booking_enabled:false,subscriptions_residency_preview_enabled:true},
    target:{startsAt:date},residencyContext:({id})=>{const v=residencyFixture({stationId:station,clientSubscriptionId:id,startsAt:date});delete v.startsAt;return v;}});
  assert.equal(result.quotes[0].status,'AVAILABLE');
  assert.equal(result.quotes[0].freeMinutes,0);
  assert.equal(result.quotes[0].amountMinor,result.quotes[0].basePriceMinor-Math.floor(result.quotes[0].basePriceMinor*30/100));
  assert.equal(result.findings.filter(f=>f.residencyRead).length,1);
  assert.ok(result.steps.includes('price'));
  assert.deepEqual(result.steps.filter(step => usageReadSteps.includes(step)), []);
  const disabled=preview({composition:residencyComposition,subscriptions:[row],target:{startsAt:date}});
  assert.equal(disabled.quotes[0].status,'UNAVAILABLE');
  assert.equal(disabled.quotes[0].reasonCode,'RESIDENCY_BOOKING_NOT_CONFIGURED');
});

test('residency group preview applies 50 percent without visit-redemption eligibility',()=>{
  const date=new Date(Math.ceil((Date.now()+3600000)/1800000)*1800000+10800000).toISOString().slice(0,19)+'+03:00';
  const exercise={id:uuid(98),studio:{id:station},room:{id:room},direction:{id:6307},type:{id:2349},
    timeFrom:date,timeTo:new Date(Date.parse(date)+3600000).toISOString(),availableClientSubscriptions:[]};
  const row=subscription(RESIDENCY_PRODUCT_ID,{visitsLeft:0});
  const result=preview({composition:residencyComposition,subscriptions:[row],groupExercise:exercise,globals:{...residencyGlobals,subscriptions_residency_booking_enabled:false,subscriptions_residency_preview_enabled:true},
    residencyContext:({id})=>{const v=residencyFixture({clientSubscriptionId:id});delete v.startsAt;return v;}});
  assert.equal(result.quotes[0].status,'AVAILABLE');
  assert.equal(result.quotes[0].kind,'GROUP_TRAINING_SUBSCRIPTION_DISCOUNT_V1');
  assert.equal(result.quotes[0].discountPercent,50);
  assert.equal(result.quotes[0].amountMinor,275000);
  assert.equal(result.quotes[0].freeMinutes,0);
  assert.equal(result.findings.filter(f=>f.residencyRead).length,1);
});

test('residency group preview does not discount «Первая пробная тренировка» (direction 3108)',()=>{
  const date=new Date(Math.ceil((Date.now()+3600000)/1800000)*1800000+10800000).toISOString().slice(0,19)+'+03:00';
  const exercise={id:uuid(98),studio:{id:station},room:{id:room},direction:{id:3108},type:{id:605},
    timeFrom:date,timeTo:new Date(Date.parse(date)+3600000).toISOString(),availableClientSubscriptions:[]};
  const row=subscription(RESIDENCY_PRODUCT_ID,{visitsLeft:0});
  const result=preview({composition:residencyComposition,subscriptions:[row],groupExercise:exercise,
    globals:{...residencyGlobals,subscriptions_residency_booking_enabled:false,subscriptions_residency_preview_enabled:true},
    residencyContext:({id})=>{const v=residencyFixture({clientSubscriptionId:id});delete v.startsAt;
      v.context.policy.benefitRules.find(rule=>rule.category==='GROUP_TRAINING').externalEventTypeIds.push('viva:direction:3108:type:605');return v;}});
  assert.equal(result.quotes[0].status,'UNAVAILABLE');
  assert.equal(result.quotes[0].amountMinor,null);
  assert.equal(result.quotes[0].reasonCode,'RESIDENCY_TRIAL_TRAINING_EXCLUDED');
  assert.equal(result.findings.filter(f=>f.residencyRead).length,0);
});

test('the installed Residency router can take the same shortcut exactly once', () => {
  const installed = composeResidencyPreview(router, { skipUnusedUsage: false });
  assert.equal(optimizeResidencyPreviewUsageReads(installed), residencyRouterBody);
  assert.throws(() => optimizeResidencyPreviewUsageReads(residencyRouterBody), /already installed/);
  assert.throws(() => optimizeResidencyPreviewUsageReads(router), /must be installed/);
});

const usageReadSteps = ['activeBookings', 'historyBookings', 'operations'];
const residencyStartsAt = () => new Date(Date.now() + 86400000).toISOString().slice(0, 10) + 'T12:00:00+03:00';
const residencyEvent = ({ startsAt, tournament = false }) => ({
  id: uuid(98), studio: { id: station }, room: { id: room },
  direction: { id: tournament ? 5278 : 6307 }, type: { id: tournament ? 839 : 2349 },
  timeFrom: startsAt, timeTo: new Date(Date.parse(startsAt) + 90 * 60000).toISOString(),
  availableClientSubscriptions: [],
});
const residencyEvidence = tournaments => ({ id }) => residencyFixture({ clientSubscriptionId: id, tournaments });

test('only Residency skips usage reads and still verifies the tournament tariff and CUP context', () => {
  const exercise = residencyEvent({ startsAt: residencyStartsAt(), tournament: true });
  for (const tournaments of [true, false]) {
    const result = preview({
      composition: residencyComposition, ids: null,
      subscriptions: [subscription(RESIDENCY_PRODUCT_ID, { visitsLeft: 0 })],
      groupExercise: exercise, eventTarget: { targetKind: 'TOURNAMENT', exerciseId: exercise.id },
      globals: residencyGlobals, residencyContext: residencyEvidence(tournaments),
      active: [null], history: [null], operations: { invalid: true },
    });
    const quote = soleQuote(result);
    assert.deepEqual(result.steps, ['start', 'profile', 'groupExercise', 'subscriptions', 'metadata',
      'catalog', 'groupTariff', 'residency_context']);
    assert.equal(quote.kind, 'TOURNAMENT_SUBSCRIPTION_DISCOUNT_V1');
    assert.equal(quote.basePriceMinor, 550000);
    assert.equal(quote.status, tournaments ? 'AVAILABLE' : 'UNAVAILABLE');
    assert.equal(quote.amountMinor, tournaments ? 275000 : null);
    assert.equal(quote.reasonCode, tournaments ? null : 'RESIDENCY_BOOKING_CONTEXT_INVALID');
  }
});

test('mixed Residency and RA retain the daily allowance calculation in either order', () => {
  const startsAt = residencyStartsAt();
  const exercise = { ...residencyEvent({ startsAt }), direction: { id: 3685 }, type: { id: 605 } };
  const residency = subscription(RESIDENCY_PRODUCT_ID, { visitsLeft: 0 });
  const other = subscription(RA, { subscriptionId: uuid(21) });
  const previousBooking = {
    id: uuid(81), clientId: actor, clientSubscriptionId: other.subscriptionId,
    paymentType: 'SUBSCRIPTION', isCancelled: false,
    exercise: { ...exercise, id: uuid(82), timeFrom: startsAt.replace('12:00', '08:00'),
      timeTo: startsAt.replace('12:00', '09:30') },
  };
  const evidence = ({ id }) => {
    const value = residencyFixture({ clientSubscriptionId: id });
    value.context.policy.benefitRules.find(rule => rule.category === 'GROUP_TRAINING')
      .externalEventTypeIds.push('viva:direction:3685:type:605');
    return value;
  };
  for (const subscriptions of [[residency, other], [other, residency]]) {
    const options = { composition: residencyComposition, ids: null, subscriptions, groupExercise: exercise,
      planProducts: [RA], globals: residencyGlobals, residencyContext: evidence };
    const result = preview({ ...options, active: [previousBooking], history: [previousBooking] });
    const byId = new Map(result.quotes.map(quote => [quote.subscriptionId, quote]));
    assert.deepEqual(result.steps.filter(step => usageReadSteps.includes(step)), usageReadSteps);
    assert.equal(byId.get(residency.subscriptionId)?.amountMinor, 275000);
    assert.equal(byId.get(other.subscriptionId)?.amountMinor, 275000);
    assert.equal(result.findings.find(finding => finding.input)?.input.usage.freeFirstEvent.usedEventsToday, 1);
    assert.equal(preview(options).quotes.find(quote => quote.subscriptionId === other.subscriptionId)?.amountMinor, 0);
    assert.throws(() => preview({ ...options, history: [null] }), /PRICE_PREVIEW_BOOKINGS_INCOMPLETE/);
    assert.throws(() => preview({ ...options, operations: { invalid: true } }), /LK1_ALLOWANCE_READ_FAILED/);
  }
});

test('a requested instance without verified product metadata keeps the usage checks', () => {
  const residency = subscription(RESIDENCY_PRODUCT_ID);
  const unknown = subscription(UNKNOWN, { subscriptionId: uuid(21) });
  const result = preview({
    composition: residencyComposition, subscriptions: [residency, unknown],
    groupExercise: residencyEvent({ startsAt: residencyStartsAt() }),
    globals: residencyGlobals, residencyContext: residencyEvidence(false),
    instances: [{ _id: JSON.stringify(['instance', 'iSkq6G', actor, residency.subscriptionId]),
      kind: 'instance', tenantKey: 'iSkq6G', actorClientId: actor, subscriptionId: residency.subscriptionId,
      productId: RESIDENCY_PRODUCT_ID }],
  });
  assert.deepEqual(result.steps.filter(step => usageReadSteps.includes(step)), usageReadSteps);
  assert.equal(result.quotes.find(quote => quote.subscriptionId === unknown.subscriptionId)?.reasonCode,
    'SUBSCRIPTION_PRODUCT_CURRENT_STATE_UNAVAILABLE');
});


test('weekly RA uses the same quote and booking decision at 7/8 active bookings', requiresResolver, () => {
  const ordinary = { ...planRule(RA, 'ra', PLAN_FROM), maxActiveBookings: 8 };
  const { desired: planRules } = buildRaBoostPlanRulesTransition({ formatVersion: 1, rules: [ordinary] });
  for (const count of [7, 8]) {
    const active = Array.from({ length: count }, (_, index) => ({ id: uuid(130 + index),
      clientSubscriptionId: uuid(20), paymentType: 'SUBSCRIPTION',
      exerciseDate: '2099-09-22T07:00:00+03:00', timeFrom: '2099-09-22T07:00:00+03:00',
      timeTo: '2099-09-22T08:00:00+03:00', exerciseId: uuid(230 + index),
      exerciseType: { id: 1613 }, exerciseDirection: { id: 4588 } }));
    const results = [RA, RA_BOOST_PRODUCT_ID].map(productId => preview({
      subscriptions: [subscription(productId)], planRules, active,
    }));
    const [monthly, weekly] = results.map(soleQuote);
    assert.deepEqual([weekly.freeMinutes, weekly.paidMinutes, weekly.amountMinor],
      [monthly.freeMinutes, monthly.paidMinutes, monthly.amountMinor]);
    assert.equal(weekly.freeMinutes, count === 7 ? 60 : 0);
    const { input, decision } = results[1].findings[0];
    assert.equal(input.lk1ProductBinding.policyProductId, RA_BOOST_PRODUCT_ID);
    assert.equal(decision.benefit.finalPriceMinor, weekly.amountMinor);
    assert.equal(decision.subscriptionVisitCount, count === 7 ? 1 : 0);
  }
});

test('Orbit preview refuses only that subscription at other stations or for singles', () => {
  const full = patchOrbitPreview(composed.router);
  const orbitComposition = makeComposition({ ...composed, router: full }, full.slice(full.indexOf('// Diagnostic observer:')));
  const subscriptions = [subscription(ORBIT_PRODUCT_ID), subscription(RA, { subscriptionId: uuid(87) })];
  const base = { subscriptions, planProducts: [RA], composition: orbitComposition };
  const excluded = preview(base);
  assert.equal(excluded.statusCode, 200);
  assert.equal(excluded.quotes.length, 2);
  assert.equal(excluded.quotes[0].reasonCode, 'LK1_ORBIT_STATION_UNAVAILABLE');
  assert.equal(excluded.quotes[1].reasonCode, null);

  const singles = preview({ ...base, target: { stationId: ORBIT_STUDIOS[0], shareCount: 2 } });
  assert.equal(singles.statusCode, 200);
  assert.equal(singles.quotes[0].reasonCode, 'LK1_ORBIT_EVENT_UNAVAILABLE');
  assert.equal(singles.quotes[1].reasonCode, null);

  const included = preview({ ...base, target: { stationId: ORBIT_STUDIOS[0], shareCount: 4 } });
  assert.equal(included.statusCode, 200);
  assert.equal(included.quotes[0].reasonCode, null);
  assert.equal(included.findings[0].input.lk1ProductBinding.policyProductId, ORBIT_PRODUCT_ID);
});
