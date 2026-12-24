import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  EXPERT_TRAINING_DIRECTION_IDS,
  PRO_TRAINING_DIRECTION_IDS,
  PRO_TRAINING_SUBSCRIPTION_PRODUCT_IDS,
  isExpertTraining,
  isExpertTrainingName,
  isProTraining,
  isProTrainingName,
  isProTrainingSubscriptionProduct,
} from "../../src/utils/proTrainingExclusion.ts";

const groupSchedulePageSource = fs.readFileSync("src/components/group-schedule/GroupSchedulePage.tsx", "utf8");
const findGamePageSource = fs.readFileSync("src/components/games/FindGamePage.tsx", "utf8");

const summary = (overrides: Record<string, unknown> = {}) => ({
  id: "exercise-1",
  title: "Тренировка ПРО уровень C/C+",
  typeId: 605,
  typeName: "Падел групповая тренировка",
  directionId: 5507,
  directionName: "Тренировка ПРО уровень C/C+",
  raw: {},
  ...overrides,
});
const expertSummary = (overrides: Record<string, unknown> = {}) => summary({
  title: "Тренировка Эксперт уровень D+",
  directionId: 7759,
  directionName: "Тренировка Эксперт уровень D+",
  ...overrides,
});

test("the PRO direction ids are the four owner-named directions plus their levels", () => {
  assert.deepEqual([...PRO_TRAINING_DIRECTION_IDS], [5502, 5503, 5504, 5505, 5506, 5507]);
  for (const directionId of PRO_TRAINING_DIRECTION_IDS) {
    assert.equal(isProTraining(summary({ directionId, directionName: null, title: null })), true,
      `direction ${directionId} must be PRO`);
  }
});

test("the Expert directions are recognized by exact id and standalone name only", () => {
  assert.deepEqual([...EXPERT_TRAINING_DIRECTION_IDS], [7759, 7760]);
  for (const directionId of EXPERT_TRAINING_DIRECTION_IDS) {
    assert.equal(isExpertTraining(expertSummary({ directionId, directionName: null, title: null })), true);
    assert.equal(isProTraining(expertSummary({ directionId, directionName: null, title: null })), false);
  }
  assert.equal(isExpertTraining(expertSummary({ directionId: null })), true);
  assert.equal(isExpertTraining({ direction: { id: 7760, name: "Тренировка Эксперт уровень С/С+" } }), true);
  assert.equal(isExpertTraining({ directionName: "Тренировка Эксперт уровень D+" }), true);
  assert.equal(isExpertTraining({ title: "тренировка эксперт уровень d+" }), true);
  for (const directionName of ["Экспертный режим", "Пробная групповая тренировка", "Тренировка ПРО уровень D"]) {
    assert.equal(isExpertTrainingName(directionName), false, `${directionName} must not be Expert`);
    assert.equal(isExpertTraining({ directionName, directionId: 9999 }), false);
  }
  assert.equal(isExpertTraining(summary()), false);
  assert.equal(isExpertTraining(null), false);
  assert.equal(isExpertTraining("Тренировка Эксперт уровень D"), false);
  assert.equal(isExpertTraining({}), false);
  assert.equal(isExpertTraining({ directionId: "7760" }), true, "a numeric string id stays usable");
});

test("the PRO marker matches the real direction names of the catalogue", () => {
  assert.equal(isProTraining(summary({ directionId: null, raw: {} })), true);
  assert.equal(isProTraining({ direction: { id: 5506, name: "Тренировка ПРО уровень D+" } }), true);
  assert.equal(isProTraining({ directionName: "Игра+Тренер ПРО уровень D+" }), true);
  assert.equal(isProTraining({ direction: { name: "Игра+Тренер ПРО уровень C/C+" } }), true);
  assert.equal(isProTraining({ title: "тренировка про уровень d" }), true);
});

test("ordinary trainings whose name merely starts with «про» are never PRO", () => {
  const ordinary = [
    "Первая пробная тренировка",
    "Пробная групповая тренировка",
    "Пробное Динамо",
    "Аренда со скидкой - Профсоюзная",
    "Игра в манеже на Профсоюзной",
    "Просто аренда корта",
    "Тренировка уровень D+",
    "Игра+Тренер уровень D",
  ];
  for (const directionName of ordinary) {
    assert.equal(isProTrainingName(directionName), false, `${directionName} must not be PRO`);
    assert.equal(isProTraining({ directionName, directionId: 9999 }), false, `${directionName} must not be PRO`);
  }
  assert.equal(isProTrainingName("Профессиональная тренировка"), false);
  assert.equal(isProTrainingName(""), false);
  assert.equal(isProTrainingName(null), false);
});

test("a record without a resolvable direction is not PRO", () => {
  assert.equal(isProTraining(null), false);
  assert.equal(isProTraining(undefined), false);
  assert.equal(isProTraining("Тренировка ПРО уровень D"), false);
  assert.equal(isProTraining([]), false);
  assert.equal(isProTraining({}), false);
  assert.equal(isProTraining({ directionId: "5507" }), true, "a numeric string id stays usable");
});

test("the group schedule keeps Expert discount-only while PRO uses the ordinary subscription contour", () => {
  assert.match(groupSchedulePageSource, /import \{ isExpertTraining, isProTraining, isProTrainingSubscriptionProduct \} from "\.\.\/\.\.\/utils\/proTrainingExclusion";/);
  assert.match(groupSchedulePageSource, /const expertTrainingSelected = useMemo\(\s*\(\) => Boolean\(selectedDetail && isExpertTraining\(selectedDetail\)\),/);
  assert.match(groupSchedulePageSource, /if \(spanishTrainingSelected \|\| kidsAcademyTrainingSelected \|\| topokratyExcluded\) \{/);
  assert.match(groupSchedulePageSource, /const fetchDiscounts = patriotsTournamentSelected\s*\? apiFetchTournamentSubscriptionDiscounts : apiFetchGroupSubscriptionDiscounts/);
  assert.match(groupSchedulePageSource, /: spanishTrainingSelected \|\| expertTrainingSelected \|\| topokratyExcluded \? checkout\.oneTimes : \[\.\.\.checkout\.oneTimes, \.\.\.checkout\.subscriptions\];/);
  assert.match(groupSchedulePageSource, /const ownedSubscriptions = checkout && !spanishTrainingSelected\s*\? expertTrainingSelected \|\| topokratyExcluded \? \[\]/);
  assert.match(groupSchedulePageSource, /getGroupScheduleOwnedSubscriptions\(checkout\.clientSubscriptions, discountPending \? null : currentDiscountQuotes\)/);
  assert.match(groupSchedulePageSource, /const shouldShowSubscriptionPurchaseLink = Boolean\(checkout && !spanishTrainingSelected && !kidsAcademyTrainingSelected && !expertTrainingSelected && !topokratyExcluded/);
  assert.match(groupSchedulePageSource, /const proTrainingSelected = useMemo\(\s*\(\) => Boolean\(selectedDetail && isProTraining\(selectedDetail\)\),/);
  assert.match(groupSchedulePageSource, /\.filter\(item => !proTrainingSelected \|\| isProTrainingSubscriptionProduct\(item\)\s*\|\| getProEnergyPackName\(item\) !== null\)/);
  assert.doesNotMatch(groupSchedulePageSource, /getGroupScheduleOwnedPacks\(checkout\.clientSubscriptions\)/);
  assert.match(groupSchedulePageSource, /const shouldShowGroupSchedulePromoSection = Boolean\(checkout && checkout\.oneTimes\.some\(isGroupSchedulePromoProduct\)\);/);
});

test("the find-game trainer card only hides plan labels for an Expert training", () => {
  assert.match(findGamePageSource, /import \{ isExpertTraining, isProTraining \} from "\.\.\/\.\.\/utils\/proTrainingExclusion";/);
  assert.match(findGamePageSource, /if \(isExpertTraining\(training\) \|\| isSpanishTrainingExercise\(training\)\) return priceValueLabel \|\| GAME_PLUS_TRAINER_DEFAULT_PRICE_VALUE_LABEL;/);
  assert.match(findGamePageSource, /const PRO_TRAINING_INCLUDED_PRICE_LABELS = \["Энергия5", "РА", "РАбуста", "РА пробная неделя"\] as const;/);
  assert.match(findGamePageSource, /if \(isProTraining\(training\)\) return \[priceValueLabel \|\| GAME_PLUS_TRAINER_DEFAULT_PRICE_VALUE_LABEL,\s*\.\.\.PRO_TRAINING_INCLUDED_PRICE_LABELS\]\.join\("\/"\);/);
});

test("the frontend PRO allowlist matches the three owner-named subscription products", () => {
  assert.deepEqual([...PRO_TRAINING_SUBSCRIPTION_PRODUCT_IDS], [
    "b91e14d1-fe6e-4d0b-be39-3e45ad86b759",
    "aa5f492e-17d1-4f02-be28-16dad1660f84",
    "d91d1ddb-6837-4c21-b28f-57da9dae6c26",
  ]);
  for (const id of PRO_TRAINING_SUBSCRIPTION_PRODUCT_IDS) {
    assert.equal(isProTrainingSubscriptionProduct(id), true);
    assert.equal(isProTrainingSubscriptionProduct({ productId: id }), true);
    assert.equal(isProTrainingSubscriptionProduct({ raw: { productId: id } }), true);
    assert.equal(isProTrainingSubscriptionProduct({ template: { id } }), true);
    assert.equal(isProTrainingSubscriptionProduct({ lk1ProductIdentity: { subscription: { productId: id } } }), true);
  }
  for (const id of ["9eb8a7a4-c195-492a-95e4-3fb82899ac10", "3b4806f1-6f9a-46df-a7d7-45075b4e7274", "unknown"]) {
    assert.equal(isProTrainingSubscriptionProduct({ productId: id }), false);
  }
  assert.equal(isProTrainingSubscriptionProduct({}), false);
  assert.equal(isProTrainingSubscriptionProduct(null), false);
});

test("the server mirror keeps both direction sets and the PRO subscription allowlist", () => {
  const serverSource = fs.readFileSync("scripts/lib/proTrainingExclusion.mjs", "utf8");
  assert.match(serverSource, /PRO_TRAINING_DIRECTION_IDS = Object\.freeze\(\[5502, 5503, 5504, 5505, 5506, 5507\]\)/);
  assert.match(serverSource, /EXPERT_TRAINING_DIRECTION_IDS = Object\.freeze\(\[7759, 7760\]\)/);
  assert.match(serverSource, /PRO_TRAINING_SUBSCRIPTION_PRODUCT_IDS = Object\.freeze\(\[/);
  assert.match(serverSource, /b91e14d1-fe6e-4d0b-be39-3e45ad86b759/);
  assert.match(serverSource, /aa5f492e-17d1-4f02-be28-16dad1660f84/);
  assert.match(serverSource, /d91d1ddb-6837-4c21-b28f-57da9dae6c26/);
  assert.match(serverSource, /isExpertTrainingDiscountRule/);
  assert.match(serverSource, /isProTrainingSubscriptionProduct/);
});
