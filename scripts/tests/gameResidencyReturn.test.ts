import { strict as assert } from "node:assert";
import { test } from "node:test";
import { type LifecycleOrder, RESIDENCY_LIFECYCLE_PRODUCT_ID as PRODUCT } from "../../src/residency/residencyLifecycleClient.ts";
import { readBookingStorefrontRoute } from "../../src/components/booking-storefront/bookingStorefrontRoute.ts";
import { sameResidencyGame, joinOrderReturnUrl, RESIDENCY_JOIN_ORDER_RETURN, attachTrainingOrder, claimTrainingPurchase, ownsTrainingIntent, saveGameTarget, sequentialPurchaseUrl } from "../../src/residency/residencyTrainingSequence.ts";
import { gameShareMinor, readExactSelectedServicePrice, returnedGameQuote, verifiedGamePurchase } from "../../src/components/games/gameResidencyReturn.ts";
import { subscriptionPriceSelectionKey, type SubscriptionPriceTarget } from "../../src/components/games/subscriptionPricePreview.ts";

const now = Date.now();
const orderId = crypto.randomUUID();
const activeSubscriptionId = crypto.randomUUID();
const serviceId = crypto.randomUUID();
const key = "padlhub_residency_training_sequence_v1";
const buyer = () => '["viva","fixture","widget","fixture","synthetic-owner"]';
const startsAt = new Date(now + 2 * 86_400_000).toISOString().replace("Z", "+03:00");
const create = { targetKind: "NEW_GAME", slotId: "room-10:00-1", stationId: crypto.randomUUID(), roomId: crypto.randomUUID(),
  masterServiceId: crypto.randomUUID(), subServiceIds: [serviceId], startsAt, durationMinutes: 60, shareCount: 4 } as const;
const join = { targetKind: "EXISTING_GAME", gameId: "synthetic-game.1:join", startsAt, durationMinutes: 60 } as const;
const order: LifecycleOrder = {
  schemaVersion: 1, orderId, mode: "NEW", state: "ACTIVE", terminal: true, terminalReason: null,
  product: { productId: PRODUCT, termDays: 30, title: "Synthetic Residency", currency: "RUB" },
  pricing: { baseAmountMinor: 79000, totalMinor: 79000, currency: "RUB" },
  consent: { expectedTotalMinor: 79000, productId: PRODUCT, acceptedAt: new Date(now - 30_000).toISOString() },
  payment: { status: "PAID", paymentUrl: null, expiresAt: null, overdue: false, instruction: null },
  recovery: { required: false, state: "NONE", reason: null, action: null, since: null },
  residency: { validFrom: new Date(now - 15_000).toISOString(), validUntil: new Date(now + 30 * 86_400_000).toISOString() },
  createdAt: new Date(now - 30_000).toISOString(), updatedAt: new Date(now - 1000).toISOString(), revision: 3,
};

for (const target of [{ ...create, subServiceIds: [...create.subServiceIds] }, join] satisfies SubscriptionPriceTarget[]) {
  test(`${target.targetKind} returns to its original target and exact ordinary price`, async () => {
    const rows = new Map<string, string>();
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
      getItem: (name: string) => rows.get(name) ?? null,
      setItem: (name: string, value: string) => rows.set(name, value),
    } });
    const exact = readExactSelectedServicePrice({ data: { [serviceId]: { price: 5500.5 } } }, [serviceId]);
    assert.equal(gameShareMinor(exact, 4), 137513);
    assert.equal(readExactSelectedServicePrice({ unrelated: { price: 5500.5 } }, [serviceId]), null);
    const intent = await saveGameTarget(target, 137513, "split", buyer);
    assert.ok(intent);
    assert.equal(await ownsTrainingIntent(intent, () => "different-account"), false);
    const attempt = claimTrainingPurchase(intent);
    assert.ok(attempt?.purchaseKey);
    assert.equal(claimTrainingPurchase(intent), null);
    assert.equal((await saveGameTarget(target, 137513, "split", buyer))?.purchaseKey, attempt.purchaseKey);
    assert.equal(await saveGameTarget({ ...target, durationMinutes: 90 }, 137513, "split", buyer), null);
    assert.equal(JSON.parse(rows.get(key)!).purchaseKey, attempt.purchaseKey);
    const bound = attachTrainingOrder(attempt, orderId);
    assert.ok(bound?.game);
    const returnUrl = new URL(sequentialPurchaseUrl(bound, true), "https://example.test");
    assert.equal(returnUrl.pathname, target.targetKind === "NEW_GAME" ? "/lk_new" : "/game_join");
    if (target.targetKind === "EXISTING_GAME") assert.equal(returnUrl.searchParams.get("joinGame"), target.gameId);
    else assert.equal(readBookingStorefrontRoute(returnUrl, "paymentRef")?.screen, "game-booking");
    assert.equal(verifiedGamePurchase(bound, bound.id, { order: { ...order, state: "PAID_ACTIVATION_PENDING" }, activeSubscriptionId: null }, now), null);
    assert.equal(verifiedGamePurchase(bound, bound.id, { order: { ...order, orderId: crypto.randomUUID() }, activeSubscriptionId }, now), null);
    assert.equal(verifiedGamePurchase(bound, crypto.randomUUID(), { order, activeSubscriptionId }, now), null);
    const purchase = verifiedGamePurchase(bound, bound.id, { order, activeSubscriptionId }, now);
    assert.ok(purchase);
    const quote = { subscriptionId: activeSubscriptionId, appliedSubscriptionProductId: PRODUCT,
      selectionKey: subscriptionPriceSelectionKey(target), status: "AVAILABLE" as const, basePriceMinor: 137513,
      amountMinor: 96260, freeMinutes: 0, paidMinutes: 60, reasonCode: "", evaluatedAt: now, expiresAt: now + 30_000 };
    assert.equal(returnedGameQuote(purchase, target, 137513, { quotes: [quote], serverTimeMs: now }, 5), quote);
    assert.equal(returnedGameQuote(purchase, { ...target, durationMinutes: 90 }, 137513, { quotes: [quote], serverTimeMs: now }, 5), null);
    assert.equal(returnedGameQuote(purchase, target, 137513, { quotes: [{ ...quote, amountMinor: 96261 }], serverTimeMs: now }, 5), null);
    assert.equal(returnedGameQuote(purchase, target, 137513, { quotes: [{ ...quote, evaluatedAt: now - 1001 }], serverTimeMs: now }, 5), null);
    assert.equal(returnedGameQuote(purchase, target, 137513, { quotes: [quote], serverTimeMs: now }, 31000), null);
  });
}

test("native game order restores the BOOKING V2 game card outside the organizer callback", () => {
  const gameId = "pay_" + crypto.randomUUID();
  const url = new URL(joinOrderReturnUrl(orderId, gameId), "https://example.test");
  assert.deepEqual(readBookingStorefrontRoute(url, "paymentRef"), { screen: "game-join", eventId: gameId, date: null });
  assert.equal(url.searchParams.get(RESIDENCY_JOIN_ORDER_RETURN), orderId);
  assert.equal(url.searchParams.has("paymentRef"), false);
});

test("CREATE rejects another durable slot ID while allowing a reordered generated index", () => {
  const game = { ...create, subServiceIds: [...create.subServiceIds] };
  assert.equal(sameResidencyGame({ game, basePriceMinor: 137500 }, { ...game, slotId: "other" }, 137500), false);
  const slot = game.roomId + "-" + game.startsAt.slice(11, 16) + "-";
  assert.ok(sameResidencyGame({ game: { ...game, slotId: slot + 1 }, basePriceMinor: 137500 }, { ...game, slotId: slot + 2 }, 137500));
});
