import { isSpanishTrainingExercise } from "../lib/spanishTrainingExclusion.mjs";
// PRO trainings use the ordinary managed subscription benefit only for the RA-family
// products named by the owner (РА, РАбуста, РА пробная неделя) plus the existing Energy
// visit packs. Expert trainings are discount-only: managed RA/Academy rules may grant
// exactly 50%, never a visit write-off/free-first-event. The cases drive the reviewed
// hook text itself, so a guard that drifts out of the composed body fails here instead
// of in production.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { hubGatewaySource, proTrainingExclusionSource } from "../lib/eventPaymentSources.mjs";
import { isExpertTrainingDiscountRule, isExpertTrainingExercise, isProTrainingEnergyPack,
  isProTrainingExercise, isProTrainingSubscriptionProduct } from "../lib/proTrainingExclusion.mjs";
import { isTopokratyClubPack, isTopokratyExercise } from "../lib/topokratyExclusion.mjs";

const read = relative => fs.readFileSync(new URL(relative, import.meta.url), "utf8");
const hooks = read("../nodered_lk1_hub_nodes/gateway_hooks.js");
const previewRouter = read("../nodered_subscription_price_preview_nodes/router.js");
const previewPatch = read("../patch_nodered_subscription_price_preview.mjs");
const RA = "b91e14d1-fe6e-4d0b-be39-3e45ad86b759";
const RA_BOOST = "aa5f492e-17d1-4f02-be28-16dad1660f84";
const RA_TRIAL = "d91d1ddb-6837-4c21-b28f-57da9dae6c26";
const ACADEMY = "9eb8a7a4-c195-492a-95e4-3fb82899ac10";
const ACADEMY_PROMO = "6bda152b-0a9c-4308-82d0-3cd4e6aa680d";
const RA_PROMO = "3b4806f1-6f9a-46df-a7d7-45075b4e7274";

/** The reviewed fragments of gateway_hooks.js, exactly as patch_live_lk1_hub.mjs splits them. */
function hookSections(source) {
  const parts = source.split(/^\/\/ HUB_([A-Z]+)\s*$/m);
  const result = {};
  for (let i = 1; i < parts.length; i += 2) result[parts[i]] = parts[i + 1].trim();
  return result;
}

const exercise = (overrides = {}) => ({
  id: "exercise-1",
  direction: { id: 5507, name: "Тренировка ПРО уровень C/C+" },
  studio: { id: "00000000-0000-4000-8000-000000000002" },
  room: { id: "00000000-0000-4000-8000-000000000003" },
  ...overrides,
});
const expertExercise = (overrides = {}) => exercise({
  direction: { id: 7759, name: "Тренировка Эксперт уровень D+" },
  ...overrides,
});

test("the server rule matches PRO and Expert directions and never a near name", () => {
  for (const directionId of [5502, 5503, 5504, 5505, 5506, 5507]) {
    assert.equal(isProTrainingExercise(exercise({ direction: { id: directionId } })), true, `PRO ${directionId}`);
    assert.equal(isExpertTrainingExercise(exercise({ direction: { id: directionId } })), false);
  }
  for (const directionId of [7759, 7760]) {
    assert.equal(isExpertTrainingExercise(exercise({ direction: { id: directionId } })), true, `Expert ${directionId}`);
    assert.equal(isProTrainingExercise(exercise({ direction: { id: directionId } })), false);
  }
  assert.equal(isProTrainingExercise(exercise()), true, "the PRO name token is the fallback");
  assert.equal(isExpertTrainingExercise(exercise({ direction: { id: 9999, name: "Тренировка Эксперт уровень D+" } })), true);
  for (const name of ["Первая пробная тренировка", "Пробная групповая тренировка", "Пробное Динамо",
    "Аренда со скидкой - Профсоюзная", "Просто аренда корта", "Падел групповая тренировка",
    "Игра в манеже на Профсоюзной", "Экспертный режим"]) {
    assert.equal(isProTrainingExercise({ direction: { id: 9999, name } }), false, `${name} must not be PRO`);
    assert.equal(isExpertTrainingExercise({ direction: { id: 9999, name } }), false, `${name} must not be Expert`);
  }
  assert.equal(isProTrainingExercise(null), false);
  assert.equal(isExpertTrainingExercise(null), false);
  assert.equal(isProTrainingExercise({}), false);
  assert.equal(isExpertTrainingExercise({}), false);
  assert.equal(isProTrainingExercise({ exerciseDirection: { id: 5505 } }), true);
  assert.equal(isProTrainingExercise({ exerciseDirectionId: 5505 }), true);
  assert.equal(isProTrainingExercise({ direction: 5507 }), true);
  assert.equal(isProTrainingExercise({ direction: "5507" }), true);
  assert.equal(isExpertTrainingExercise({ exerciseDirection: { id: 7760 } }), true);
  assert.equal(isExpertTrainingExercise({ exerciseDirectionId: 7760 }), true);
  assert.equal(isExpertTrainingExercise({ direction: 7759 }), true);
  assert.equal(isExpertTrainingExercise({ direction: "7759" }), true);
  assert.equal(isExpertTrainingExercise({ exerciseDirection: 3108, directionId: 3108 }), false);
});

test("the PRO subscription allowlist is exact and covers only РА, РАбуста и РА пробная неделя", () => {
  for (const productId of [RA, RA_BOOST, RA_TRIAL]) {
    assert.equal(isProTrainingSubscriptionProduct(productId), true, productId);
    assert.equal(isProTrainingSubscriptionProduct({ productId }), true, productId);
    assert.equal(isProTrainingSubscriptionProduct({ product: { id: productId } }), true, productId);
    assert.equal(isProTrainingSubscriptionProduct({ raw: { productId } }), true, productId);
    assert.equal(isProTrainingSubscriptionProduct({ template: { id: productId } }), true, productId);
    assert.equal(isProTrainingSubscriptionProduct({ raw: { template: { id: productId } } }), true, productId);
    assert.equal(isProTrainingSubscriptionProduct({ lk1ProductIdentity: { productId } }), true, productId);
    assert.equal(isProTrainingSubscriptionProduct({ lk1ProductIdentity: { subscription: { productId } } }), true, productId);
  }
  for (const productId of [ACADEMY, ACADEMY_PROMO, RA_PROMO, "unknown"]) {
    assert.equal(isProTrainingSubscriptionProduct(productId), false, productId);
    assert.equal(isProTrainingSubscriptionProduct({ productId }), false, productId);
  }
  assert.equal(isProTrainingSubscriptionProduct({}), false);
  assert.equal(isProTrainingSubscriptionProduct(null), false);
  assert.equal(isProTrainingSubscriptionProduct([{ productId: RA }, { productId: ACADEMY }]), false,
    "a mixed list must never widen the allowlist");
  assert.equal(isProTrainingSubscriptionProduct([{ productId: RA }, { productId: RA_BOOST }]), true);
});

test("the Expert discount rule accepts managed RA/Academy families, including RA Boost, at exactly 50 percent", () => {
  for (const productId of [RA, RA_PROMO, RA_BOOST, ACADEMY, ACADEMY_PROMO]) {
    assert.equal(isExpertTrainingDiscountRule({ productId, groupTrainingDiscountPercent: 50 }), true, productId);
    assert.equal(isExpertTrainingDiscountRule({ productId, groupTrainingDiscountPercent: 100 }), false);
    assert.equal(isExpertTrainingDiscountRule({ productId: productId.toUpperCase(), groupTrainingDiscountPercent: 50 }), true);
  }
  assert.equal(isExpertTrainingDiscountRule({ productId: RA_TRIAL, groupTrainingDiscountPercent: 50 }), false);
  assert.equal(isExpertTrainingDiscountRule({ productId: "unknown", groupTrainingDiscountPercent: 50 }), false);
  assert.equal(isExpertTrainingDiscountRule(null), false);
  assert.equal(isProTrainingEnergyPack({ name: "Энергия 5 🎾" }), true);
  assert.equal(isProTrainingEnergyPack({ product: { name: "Энергия 25" } }), true);
  assert.equal(isProTrainingEnergyPack({ productId: "dfa72adf-233b-4285-8d69-e5eab4234fbe", name: "Энергия 5 🎾" }), true);
  assert.equal(isProTrainingEnergyPack({ productId: "9fb759fd-f70c-4395-84e7-57716df97e14", name: "Энергия 25" }), true);
  assert.equal(isProTrainingEnergyPack({ productId: "unknown", name: "Энергия 5" }), false);
  assert.equal(isProTrainingEnergyPack({ name: "Энергия 5", visitsLeft: 0 }), false);
  assert.equal(isProTrainingEnergyPack({ name: "Энергия 5", visitsLeft: 1 }), true);
  assert.equal(isProTrainingEnergyPack({ name: "Энергия турниры" }), false);
  assert.equal(isProTrainingEnergyPack({ name: "Лето.Падел.РА" }), false);
});

/**
 * Runs the reviewed HUB_EXERCISE fragment with intercepting stubs: every helper the
 * fragment calls resolves through the proxy, so only the real control flow under test
 * decides the outcome.
 */
function runExerciseHook(options = {}) {
  const calls = { findOwnedSubscriptions: 0, finishError: [] };
  const stubs = new Proxy({
    ctx: { caller: "http", tenantKey: "iSkq6G", clientSubscriptionId: "sub-1", managedAction: "BOOK_GROUP_TRAINING" },
    msg: {},
    isProTrainingExercise,
    isExpertTrainingExercise,
    isProTrainingSubscriptionProduct,
    isExpertTrainingDiscountRule,
    isSpanishTrainingExercise,
    kidsTrainingExcludesSubscription: () => false,
    isProTrainingEnergyPack,
    isTopokratyExercise,
    isTopokratyClubPack,
    resolveCategory: () => options.category ?? "group_training",
    isNewYearTournament: value => Number(value.direction?.id) === 7583,
    exerciseDirectionId: value => Number(value.direction?.id),
    findOwnedSubscriptions: () => { calls.findOwnedSubscriptions += 1; return options.selectedOwned ?? []; },
    lk1Config: () => options.rule ?? { matched: false },
    lk1ReadPlanRules: () => options.planRules ?? null,
    lk1QuoteOwned: () => options.quoteOwned ?? options.selectedOwned ?? [],
    lk1Quote: () => ({ code: "LK1_EVENT_TARIFF_UNVERIFIED" }),
    managedActionForTarget: () => "BOOK_GROUP_TRAINING",
    finishError: (ctx, status, message, body) => { calls.finishError.push({ status, message, body }); return { finished: true }; },
    lk1Stop: (ctx, code) => ({ stopped: code }),
    prepareUserGet: (ctx, step) => ({ prepared: step }),
    emit: index => ({ emitted: index }),
    global: { get: () => null },
    LK1_PRODUCT_POLICY_GLOBAL: "subscriptions_lk1_product_policy",
    OUTPUT_FINAL: 4,
    OUTPUT_MANAGED_POLICY: 6,
  }, {
    has: () => true,
    get: (target, key) => (key in target ? target[key] : globalThis[key]),
  });
  const section = hookSections(hooks).EXERCISE;
  assert.ok(section && section.includes("PRO_TRAINING_SUBSCRIPTION_UNAVAILABLE"), "the PRO guard must live in HUB_EXERCISE");
  assert.ok(section.includes("EXPERT_TRAINING_SUBSCRIPTION_UNAVAILABLE"), "the Expert guard must live in HUB_EXERCISE");
  const factory = new Function("stubs", `with (stubs) { return (ctx, exercise, msg) => {\n${section}\n}; }`);
  return { result: factory(stubs)(stubs.ctx, options.exercise ?? exercise(), stubs.msg), calls };
}

test("Expert is discount-only: a managed 50% RA/Academy rule reaches the tariff path", () => {
  for (const productId of [RA, RA_PROMO, RA_BOOST, ACADEMY, ACADEMY_PROMO]) {
    const rule = { matched: true, rule: { productId, groupTrainingDiscountPercent: 50 } };
    const owned = [{ id: "sub-1", productId, name: "arbitrary name" }];
    const accepted = runExerciseHook({ exercise: expertExercise(), rule, selectedOwned: owned });
    assert.equal(accepted.calls.finishError.length, 0, productId);
    assert.equal(accepted.result.prepared, "lk1_event_tariff");
    const absent = runExerciseHook({ exercise: expertExercise(), rule, planRules: {}, selectedOwned: [] });
    assert.equal(absent.result.prepared, "lk1_money_owned_subscriptions");
    for (const badRule of [{ ...rule, legacy: true }, { ...rule, code: "RULE_INVALID" },
      { ...rule, rule: { ...rule.rule, groupTrainingDiscountPercent: 100 } },
      { ...rule, rule: { ...rule.rule, productId: "unknown" } }]) {
      assert.equal(runExerciseHook({ exercise: expertExercise(), rule: badRule, selectedOwned: owned })
        .calls.finishError[0]?.body.code, "EXPERT_TRAINING_SUBSCRIPTION_UNAVAILABLE");
    }
  }
  const energy = runExerciseHook({ exercise: expertExercise(), rule: { matched: false },
    selectedOwned: [{ id: "sub-1", name: "Энергия 5 🎾" }] });
  assert.equal(energy.calls.finishError[0]?.body.code, "EXPERT_TRAINING_SUBSCRIPTION_UNAVAILABLE",
    "Energy visit packs are not a discount-only Expert path");
});

test("PRO allows only the named RA-family subscriptions and the existing Energy packs", () => {
  for (const productId of [RA, RA_BOOST]) {
    const rule = { matched: true, rule: { productId, groupTrainingDiscountPercent: 50 } };
    const accepted = runExerciseHook({ rule, selectedOwned: [{ id: "sub-1", productId }] });
    assert.equal(accepted.calls.finishError.length, 0, productId);
    assert.equal(accepted.result.prepared, "lk1_event_tariff");
  }
  // The trial week has no managed plan rule; the allowlist lets its legacy visit path proceed.
  const trial = runExerciseHook({ rule: { matched: false },
    selectedOwned: [{ id: "sub-1", template: { id: RA_TRIAL }, name: "РА пробная неделя" }] });
  assert.equal(trial.calls.finishError.length, 0);
  // Once the plan rule resolves the product identity, that identity is authoritative.
  const resolvedRule = runExerciseHook({ rule: { matched: true,
    rule: { productId: RA, groupTrainingDiscountPercent: 50 } }, selectedOwned: [{ id: "sub-1" }] });
  assert.equal(resolvedRule.calls.finishError.length, 0);
  assert.equal(resolvedRule.result.prepared, "lk1_event_tariff");
  // The old 50% product list (Academy and RA promo) is no longer a PRO subscription.
  for (const productId of [ACADEMY, ACADEMY_PROMO, RA_PROMO, "unknown"]) {
    const denied = runExerciseHook({ rule: { matched: true, rule: { productId, groupTrainingDiscountPercent: 50 } },
      selectedOwned: [{ id: "sub-1", productId }] });
    assert.equal(denied.calls.finishError[0]?.body.code, "PRO_TRAINING_SUBSCRIPTION_UNAVAILABLE", productId);
    assert.equal(denied.calls.findOwnedSubscriptions, 1, "the owner row is resolved before the refusal");
  }
  const energy = runExerciseHook({ rule: { matched: false }, selectedOwned: [{ id: "sub-1", name: "Энергия 5 🎾" }],
    quoteOwned: [{ id: "sub-1", name: "Энергия 5 🎾" }] });
  assert.equal(energy.calls.finishError.length, 0, "Energy 5 reaches the legacy visit path");
  const energy25 = runExerciseHook({ rule: { matched: false }, selectedOwned: [{ id: "sub-1", product: { name: "Энергия 25" } }],
    quoteOwned: [{ id: "sub-1", product: { name: "Энергия 25" } }] });
  assert.equal(energy25.calls.finishError.length, 0, "Energy 25 reaches the legacy visit path");
  const exhausted = runExerciseHook({ rule: { matched: false }, selectedOwned: [{ id: "sub-1", name: "Энергия 5", visitsLeft: 0 }] });
  assert.equal(exhausted.calls.finishError[0]?.body.code, "PRO_TRAINING_SUBSCRIPTION_UNAVAILABLE");
  const otherVisitPack = runExerciseHook({ rule: { matched: false }, selectedOwned: [{ id: "sub-1", name: "Энергия турниры" }] });
  assert.equal(otherVisitPack.calls.finishError[0]?.body.code, "PRO_TRAINING_SUBSCRIPTION_UNAVAILABLE");
});

test("ordinary trainings and non-group categories keep their previous contours", () => {
  const ordinary = runExerciseHook({ exercise: exercise({ direction: { id: 3108, name: "Первая пробная тренировка" } }) });
  assert.equal(ordinary.calls.findOwnedSubscriptions, 1, "an ordinary training still resolves the owned instance");
  assert.equal(ordinary.calls.finishError[0]?.body.code, "SUBSCRIPTION_NOT_OWNED_OR_UNAVAILABLE");
  const tournament = runExerciseHook({ category: "tournament",
    exercise: exercise({ direction: { id: 2617, name: "Американо ПРО" } }) });
  assert.equal(tournament.calls.findOwnedSubscriptions, 1, "a tournament stays out of the PRO rule");
  assert.equal(tournament.calls.finishError[0]?.body.code, "SUBSCRIPTION_NOT_OWNED_OR_UNAVAILABLE");
});

test("the preview exports the Expert and PRO predicates alongside direction detection", () => {
  assert.match(previewRouter, /canonical\.isExpertTrainingDiscountRule\(configured\.rule\)/);
  assert.match(previewRouter, /canonical\.isProTrainingSubscriptionProduct\(productId\)/);
  assert.match(previewPatch, /isExpertTrainingExercise/);
  assert.match(previewPatch, /isExpertTrainingDiscountRule/);
  assert.match(previewPatch, /isProTrainingSubscriptionProduct/);
  assert.match(previewPatch, /const proTraining = proTrainingEmbedding\(declared, booking\);/);
});

test("the gateway quote guard separates Expert discount-only from PRO subscription access", () => {
  const gateway = hubGatewaySource();
  assert.match(gateway, /isProTrainingSubscriptionProduct\(configured\.rule\.productId\)/);
  assert.match(gateway, /isExpertTrainingDiscountRule\(configured\.rule\)/);
  assert.match(gateway, /EXPERT_TRAINING_SUBSCRIPTION_UNAVAILABLE/);
  assert.match(gateway, /expertTraining: true, proTraining: true/);
  assert.match(gateway, /proTrainingSubscription: true/);
  assert.match(gateway, /const freeFirstCovered = ctx\.lk1\.target\?\.expertTraining !== true/);
});

test("the booking body embeds the reviewed exclusion module exactly once", () => {
  const gateway = hubGatewaySource();
  assert.equal(gateway.split("const PRO_TRAINING_DIRECTION_IDS =").length, 2,
    "the module must be embedded once and not redeclared by the gateway");
  assert.equal(gateway.split("function isProTrainingExercise(").length, 2);
  assert.equal(gateway.split("PRO_TRAINING_SUBSCRIPTION_UNAVAILABLE").length, 2,
    "the refusal code belongs to the hook, not to the embedded module");
  assert.equal(gateway.split("EXPERT_TRAINING_SUBSCRIPTION_UNAVAILABLE").length, 2);
  assert.match(proTrainingExclusionSource(), /PRO_TRAINING_DIRECTION_IDS = Object\.freeze\(\[5502, 5503, 5504, 5505, 5506, 5507\]\)/);
  assert.match(proTrainingExclusionSource(), /EXPERT_TRAINING_DIRECTION_IDS = Object\.freeze\(\[7759, 7760\]\)/);
  assert.match(proTrainingExclusionSource(), /function isExpertTrainingExercise\(value\) \{/);
  assert.match(proTrainingExclusionSource(), /function isProTrainingSubscriptionProduct\(value\) \{/);
  assert.doesNotMatch(proTrainingExclusionSource(), /^export /m);
  assert.doesNotMatch(proTrainingExclusionSource(), /\bctx\b|\bmsg\b/);
});
