import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSplitComparableIdSet,
  findExplicitSplitSubscriptionById,
  filterSplitCategoryCompatibleSubscriptions,
  filterSplitEligibleSubscriptions,
  isNoSubscriptionsAvailableError,
  resolveSplitSubscriptionSelectionId,
  isSplitSubscriptionValidForGameDate,
  resolveSplitSubscriptionLifecycle,
  resolveSplitSubscriptionUnavailableMessage,
} from "../../src/components/games/splitSubscriptionAvailability.ts";

import { includeResidencyGameSubscriptions } from "../../src/components/games/residencyGameDiscovery.ts";
import type { Subscription } from "../../src/utils/apiClient.ts";
import { RESIDENCY_PRODUCT_ID } from "../../src/residency/residencyPurchase.ts";
import { createJoinSubscriptionPriceTarget, createSubscriptionPriceTarget,
  subscriptionPricePreview, subscriptionPriceSelectionKey } from "../../src/components/games/subscriptionPricePreview.ts";

const openGameCategory = {
  hasStudioLimitation: false,
  availableStudios: [],
  hasTypeLimitation: true,
  availableTypes: [{ id: "1613", name: "Открытая игра" }],
  hasDirectionLimitation: false,
  availableDirections: [],
};

test("split subscription availability accepts subscriptions that cover the game date", () => {
  assert.equal(
    isSplitSubscriptionValidForGameDate(
      { expirationDate: "2026-06-22" },
      "2026-06-22",
    ),
    true,
  );
  assert.equal(
    isSplitSubscriptionValidForGameDate(
      { expirationDate: "2026-06-21" },
      "2026-06-22",
    ),
    false,
  );
});

test("split subscription unavailable message mentions the expiry date", () => {
  const message = resolveSplitSubscriptionUnavailableMessage({
    subscriptions: [
      {
        subscriptionId: "sub-1",
        name: "Лето",
        status: "ACTIVE",
        expirationDate: "2026-06-21",
        visitsLeft: 4,
        availableMinutes: null,
      },
    ],
    gameDate: "2026-06-22",
    requiredVisits: 1,
    requiredDurationMinutes: 60,
  });

  assert.equal(
    message,
    "Вы не можете вступить в данную игру: ваша подписка действует до 21.06.2026, а игра запланирована на 22.06.2026.",
  );
});

test("split subscription error matcher recognizes Viva no-subscription payloads", () => {
  assert.equal(
    isNoSubscriptionsAvailableError({
      status: 400,
      message: "Ошибка запроса (400)",
      raw: {
        error: "Viva request failed",
        details: {
          code: "BAD_REQUEST",
          message: "No subscriptions available",
        },
      },
    }),
    true,
  );
});

test("split subscription filters ignore active unrelated subscriptions and keep matching expired ones for messaging", () => {
  const subscriptions = [
    {
      subscriptionId: "sub-active-other",
      name: "Тренировки",
      status: "ACTIVE",
      expirationDate: "2026-07-01",
      visitsLeft: 8,
      availableMinutes: null,
      hasStudioLimitation: false,
      availableStudios: [],
      hasTypeLimitation: true,
      availableTypes: [{ id: "9999", name: "Тренировка" }],
      hasDirectionLimitation: false,
      availableDirections: [],
    },
    {
      subscriptionId: "sub-expired-open-game",
      name: "Открытая игра",
      status: "ACTIVE",
      expirationDate: "2026-06-21",
      visitsLeft: 4,
      availableMinutes: null,
      hasStudioLimitation: false,
      availableStudios: [],
      hasTypeLimitation: true,
      availableTypes: [{ id: "1613", name: "Открытая игра" }],
      hasDirectionLimitation: false,
      availableDirections: [],
    },
  ];
  const requiredExerciseTypeIds = buildSplitComparableIdSet(["1613"]);
  const requiredDirectionIds = buildSplitComparableIdSet(["4588"]);

  const compatible = filterSplitCategoryCompatibleSubscriptions(
    subscriptions,
    requiredExerciseTypeIds,
    requiredDirectionIds,
    "studio-1",
  );
  const eligible = filterSplitEligibleSubscriptions(
    subscriptions,
    requiredExerciseTypeIds,
    requiredDirectionIds,
    "studio-1",
    1,
    60,
    "2026-06-22",
  );

  assert.deepEqual(
    compatible.map((item) => item.subscriptionId),
    ["sub-expired-open-game"],
  );
  assert.deepEqual(eligible, []);
  assert.equal(
    resolveSplitSubscriptionUnavailableMessage({
      subscriptions: compatible,
      gameDate: "2026-06-22",
      requiredVisits: 1,
      requiredDurationMinutes: 60,
    }),
    "Вы не можете вступить в данную игру: ваша подписка действует до 21.06.2026, а игра запланирована на 22.06.2026.",
  );
});

test("split subscription filters enforce provider direction limitations", () => {
  const subscriptions = [
    {
      subscriptionId: "without-open-game-direction",
      ...openGameCategory,
      hasDirectionLimitation: true,
      availableDirections: [{ id: "2680", name: "Тренировки" }],
    },
    {
      subscriptionId: "open-game-direction",
      ...openGameCategory,
      hasDirectionLimitation: true,
      availableDirections: [{ id: "4588", name: "Открытая игра для 4-х" }],
    },
    {
      subscriptionId: "directions-unlimited",
      ...openGameCategory,
    },
  ];

  assert.deepEqual(
    filterSplitCategoryCompatibleSubscriptions(
      subscriptions,
      buildSplitComparableIdSet(["1613"]),
      buildSplitComparableIdSet(["4588"]),
      "studio-1",
    ).map((item) => item.subscriptionId),
    ["open-game-direction", "directions-unlimited"],
  );
});

test("direction-limited subscriptions fail closed when the game direction is unknown", () => {
  assert.deepEqual(
    filterSplitCategoryCompatibleSubscriptions(
      [{
        subscriptionId: "direction-limited",
        ...openGameCategory,
        hasDirectionLimitation: true,
        availableDirections: [{ id: "4588", name: "Открытая игра для 4-х" }],
      }],
      buildSplitComparableIdSet(["1613"]),
      buildSplitComparableIdSet([]),
      "studio-1",
    ),
    [],
  );
});

test("subscriptions fail closed when provider direction policy metadata is missing", () => {
  assert.deepEqual(
    filterSplitCategoryCompatibleSubscriptions(
      [{
        subscriptionId: "missing-direction-policy",
        ...openGameCategory,
        hasDirectionLimitation: undefined as unknown as boolean,
      }],
      buildSplitComparableIdSet(["1613"]),
      buildSplitComparableIdSet(["4588"]),
      "studio-1",
    ),
    [],
  );
});

test("fresh NEW subscription remains eligible for first-use activation", () => {
  const subscriptions = [{
    subscriptionId: "sub-new",
    name: "Лето.Падел.Спорт",
    status: "NEW",
    purchaseDate: "2026-08-01T08:00:00",
    autoActivationDate: "2026-08-02",
    activationDate: null,
    expirationDate: null,
    visitsLeft: 30,
    availableMinutes: null,
    ...openGameCategory,
  }];

  assert.equal(resolveSplitSubscriptionLifecycle(subscriptions[0], "2026-08-01"), "NEW_FIRST_USE_CANDIDATE");
  assert.deepEqual(
    filterSplitEligibleSubscriptions(
      subscriptions,
      buildSplitComparableIdSet(["1613"]),
      buildSplitComparableIdSet(["4588"]),
      "studio-1",
      1,
      60,
      "2026-08-01",
    ).map((item) => item.subscriptionId),
    ["sub-new"],
  );
});

test("ACTIVE is preferred over NEW and unusable ACTIVE falls back to NEW", () => {
  const newSubscription = {
    subscriptionId: "sub-new",
    name: "New",
    status: "NEW",
    activationDate: null,
    expirationDate: null,
    visitsLeft: 30,
    availableMinutes: null,
    ...openGameCategory,
  };
  const activeSubscription = {
    subscriptionId: "sub-active",
    name: "Active",
    status: "ACTIVE",
    activationDate: "2026-07-01T08:30:00",
    expirationDate: "2026-08-15",
    visitsLeft: 5,
    availableMinutes: null,
    ...openGameCategory,
  };
  const filter = (subscriptions: Array<typeof newSubscription | typeof activeSubscription>) => (
    filterSplitEligibleSubscriptions(
      subscriptions,
      buildSplitComparableIdSet(["1613"]),
      buildSplitComparableIdSet(["4588"]),
      "studio-1",
      1,
      60,
      "2026-08-01",
    ).map((item) => item.subscriptionId)
  );

  assert.deepEqual(filter([newSubscription, activeSubscription]), ["sub-active", "sub-new"]);
  assert.deepEqual(filter([newSubscription, { ...activeSubscription, expirationDate: "2026-07-31" }]), ["sub-new"]);
});

test("explicit split subscription selection is independent from provider response order", () => {
  const friendship = { subscriptionId: "friendship", name: "Дружба" };
  const control = { subscriptionId: "control", name: "РА" };

  assert.equal(
    findExplicitSplitSubscriptionById([friendship, control], "friendship"),
    friendship,
  );
  assert.equal(
    findExplicitSplitSubscriptionById([control, friendship], "friendship"),
    friendship,
  );
  assert.equal(findExplicitSplitSubscriptionById([friendship, control], null), null);
  assert.equal(findExplicitSplitSubscriptionById([friendship, control], "missing"), null);
});

test("multiple eligible subscriptions never receive an implicit default", () => {
  const friendship = { subscriptionId: "friendship" };
  const control = { subscriptionId: "control" };

  assert.equal(resolveSplitSubscriptionSelectionId([friendship], null), "friendship");
  assert.equal(resolveSplitSubscriptionSelectionId([friendship, control], null), null);
  assert.equal(resolveSplitSubscriptionSelectionId([control, friendship], null), null);
  assert.equal(resolveSplitSubscriptionSelectionId([control, friendship], "friendship"), "friendship");
  assert.equal(resolveSplitSubscriptionSelectionId([control], "friendship"), null);
});

test("unsupported and inconsistent lifecycle states stay fail-closed", () => {
  [
    "HOLD",
    "EXPIRED",
    "REFUNDED",
    "NO_VISITS",
    "INACTIVE",
    "ACTIVATED",
    "DEACTIVATED",
    "NOT_ACTIVATED",
    "REACTIVATED",
    "UNKNOWN_STATE",
    null,
  ].forEach((status) => {
    assert.equal(resolveSplitSubscriptionLifecycle({
      subscriptionId: `sub-${status}`,
      name: "Unavailable",
      status,
      purchaseDate: "2026-08-01T08:00:00",
      autoActivationDate: "2026-08-02",
      activationDate: null,
      expirationDate: "2026-09-01",
      visitsLeft: 30,
      availableMinutes: null,
    }, "2026-08-01"), "UNAVAILABLE", String(status));
  });

  assert.equal(resolveSplitSubscriptionLifecycle({
    subscriptionId: "sub-new-activated",
    name: "Inconsistent NEW",
    status: "NEW",
    activationDate: "2026-08-01T08:30:00",
    expirationDate: "2026-09-01",
    visitsLeft: 30,
    availableMinutes: null,
  }, "2026-08-01"), "UNAVAILABLE");
});

const gameDate = "2026-12-10";
const residencyRow = (n: number, patch: Partial<Subscription> & { productId?: string } = {}) => ({
  ...openGameCategory,
  hasTypeLimitation: true,
  availableTypes: [],
  hasDirectionLimitation: true,
  availableDirections: [],
  subscriptionId: `93c5a63d-a14c-43ab-bd61-${String(n).padStart(12, "0")}`,
  name: null,
  status: "ACTIVE",
  expirationDate: "2026-12-30",
  visitsLeft: 0,
  availableMinutes: 0,
  ...patch,
}) as Subscription;

test("verified paid and legacy Residency reach CREATE and JOIN quotes even without Viva category or visits", async () => {
  const paid = residencyRow(1, { status: "NEW", cost: 79000, productId: RESIDENCY_PRODUCT_ID });
  const legacy = residencyRow(2, { cost: 0, expirationDate: null });
  const categoryIds = buildSplitComparableIdSet([1613]);
  const directions = buildSplitComparableIdSet([4588]);
  const targets = [createSubscriptionPriceTarget({ slotId: "slot", stationId: "station", roomId: "room", masterServiceId: "master",
    subServiceIds: ["service"], date: gameDate, fromTime: "10:00", durationMinutes: 60, shareCount: 4 }),
  createJoinSubscriptionPriceTarget({ gameId: "game", date: gameDate, fromTime: "10:00", durationMinutes: 60 })];
  for (const [index, target] of targets.entries()) {
    assert.ok(target);
    for (const row of [paid, legacy]) {
      const ordinary = index === 0
        ? filterSplitEligibleSubscriptions([row], categoryIds, directions, "station", 1, 60, gameDate)
        : filterSplitCategoryCompatibleSubscriptions([row], categoryIds, directions, "station");
      assert.deepEqual(ordinary, []);
      const lookedUp: string[] = [];
      const choices = await includeResidencyGameSubscriptions([row], ordinary, async id => {
        lookedUp.push(id);
        return RESIDENCY_PRODUCT_ID;
      }, () => true);
      assert.deepEqual(lookedUp, [row.subscriptionId]);
      assert.equal(choices[0]?.residencyGameCandidate, true);
      const selectionKey = subscriptionPriceSelectionKey(target);
      const input = { selectionKey, subscriptionIds: choices.map(choice => choice.subscriptionId), durationMinutes: 60,
        loading: false, now: 1000 };
      const quote = { subscriptionId: row.subscriptionId, selectionKey, status: "AVAILABLE" as const,
        basePriceMinor: 87500, amountMinor: 61250, paidMinutes: 60, freeMinutes: 0,
        reasonCode: "", evaluatedAt: 1000, expiresAt: 2000 };
      assert.equal(subscriptionPricePreview({ ...input, quotes: [quote] }).amountMinor, 61250);
      assert.equal(subscriptionPricePreview({ ...input, quotes: null }).amountMinor, null);
      assert.equal(subscriptionPricePreview({ ...input, quotes: [{ ...quote, status: "UNAVAILABLE", amountMinor: null }] }).state, "unavailable");
    }
  }
});

test("expired, refunded and absent rights leave ordinary options intact", async () => {
  const ordinary = residencyRow(10, { ...openGameCategory, name: "Абонемент", visitsLeft: 2, productId: "ordinary" });
  const expired = residencyRow(11, { status: "EXPIRED", expirationDate: "2026-12-09", productId: RESIDENCY_PRODUCT_ID });
  const refunded = residencyRow(12, { status: "REFUNDED", productId: RESIDENCY_PRODUCT_ID });
  const missing = residencyRow(13, { name: "Резидентство" });
  const lookedUp: string[] = [];
  const choices = await includeResidencyGameSubscriptions([ordinary, expired, refunded, missing], [ordinary], async id => {
    lookedUp.push(id);
    return undefined;
  }, () => true);
  assert.deepEqual(lookedUp, [missing.subscriptionId]);
  assert.deepEqual(choices, [ordinary]);
  const afterFailure = await includeResidencyGameSubscriptions([missing], [ordinary], async () => {
    throw new Error("metadata unavailable");
  }, () => true);
  assert.deepEqual(afterFailure, [ordinary]);
});

test("a Residency candidate never displaces a full ordinary quote batch", async () => {
  const ordinary = Array.from({ length: 20 }, (_, n) => residencyRow(100 + n));
  const residency = residencyRow(5, { productId: RESIDENCY_PRODUCT_ID });
  assert.deepEqual(await includeResidencyGameSubscriptions([residency], ordinary, async () => RESIDENCY_PRODUCT_ID,
    () => true), ordinary);
});

test("explicit Residency cannot fall through as a Viva visit product when verification is unavailable", async () => {
  const residency = residencyRow(6, { ...openGameCategory, visitsLeft: 2, productId: RESIDENCY_PRODUCT_ID });
  assert.deepEqual(await includeResidencyGameSubscriptions([residency], [residency], async () => undefined, () => true), []);
});
