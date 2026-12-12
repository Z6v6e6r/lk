import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const gamesSource = fs.readFileSync("src/components/games/GamesPage.tsx", "utf8");
const standaloneJoinSource = fs.readFileSync("src/components/games/GameJoinPage.tsx", "utf8");

test("create preserves lifecycle checks and joins delegate balances and lifecycle to the shared server quote", () => {
  assert.match(gamesSource, /filterSplitEligibleSubscriptions,/);
  assert.doesNotMatch(gamesSource, /function\s+filterSplitEligibleSubscriptions\s*\(/);
  assert.doesNotMatch(gamesSource, /function\s+isSplitSubscriptionStatusActive\s*\(/);
  assert.doesNotMatch(
    gamesSource,
    /preferredPaymentMode === "subscription" && !canUseSplitSubscription\s*\?\s*"one_time"/,
  );
  assert.match(gamesSource, /Не удалось определить доступный абонемент\. Обновите список и попробуйте снова\./);
  for (const source of [gamesSource, standaloneJoinSource]) {
    assert.match(source, /const ordinary\s*=\s*excludeDeclaredResidencyFromVisitOptions\(filterSplitCategoryCompatibleSubscriptions\s*\(/);
    assert.match(source, /const subscriptionsResult = await fetchJoinSubscriptions\(\)/);
    assert.match(source, /discoverResidencyGameSubscriptions\(subscriptionsResult\.data, ordinary, isCurrent, \{ activeOnly: true \}, subscriptionsResult\.latest\)/);
    assert.match(source, /createJoinSubscriptionPriceTarget/);
    assert.match(source, /<JoinSubscriptionOptions/);
    assert.match(source, /Сначала проверьте стоимость и лимиты по выбранной подписке/);
  }
});

test("all split join entrypoints require an explicit client subscription selection", () => {
  for (const source of [gamesSource, standaloneJoinSource]) {
    assert.match(
      source,
      /const requestedClientSubscriptionId = String\([^)]*ClientSubscriptionId \|\| ""\)\.trim\(\);/,
    );
    assert.match(source, /Выберите абонемент для списания/);
    assert.match(source, /option\.subscriptionId/);
    assert.match(source, /clientSubscriptionId: resolvedClientSubscriptionId/);
    assert.doesNotMatch(source, /eligibleSubscriptionCandidates\[0\]/);
  }

  assert.match(gamesSource, /resolveSplitSubscriptionSelectionId\s*\(/);
  assert.match(gamesSource, /publicCreateNeedsSplitSubscriptionSelection/);
});

test("create uses the verified Residency quote for a new attempt and permits exact pending recovery", () => {
  assert.match(gamesSource, /const ordinary = excludeDeclaredResidencyFromVisitOptions\(filterSplitEligibleSubscriptions\(/);
  assert.match(gamesSource, /discoverResidencyGameSubscriptions\(result.data, ordinary, isCurrent\)/);
  const checkout = gamesSource.slice(gamesSource.indexOf("const handleSplitGamePay = "), gamesSource.indexOf("const submitSplitGamePayment = "));
  assert.match(checkout, /\.residencyGameCandidate\)[\s\S]*?\.state !== "available"[\s\S]*?!hasPendingPadelSplitCreate\(/);
  assert.ok(checkout.indexOf("Цена по резидентству не подтверждена") < checkout.indexOf("await apiCreatePadelSplitGamePayment"));
  assert.match(checkout, /clientSubscriptionId: resolvedClientSubscriptionId/);
});

test("Residency discovery refreshes even after a complete cached list and has its own failure path", () => {
  const source = fs.readFileSync("src/components/games/residencyGameSubscriptions.ts", "utf8");
  assert.match(source, /apiFetchSubscriptions\(\{ size: 1000, fresh: true \}\)/);
  assert.match(source, /if \(freshList\?\.token === token\) return freshList.request/);
  assert.match(source, /const latest = freshJoinList\(token\);\s*if \(snapshot\.data\?\.content\?\.length\)/);
  assert.match(source, /const current = latest === undefined\s*\? await freshJoinList\(token\)[\s\S]*?: await latest;/);
  assert.match(source, /sanitizeSubscriptionSnapshot\(current\) \?\? sanitizeSubscriptionSnapshot\(snapshot\)/);
});
