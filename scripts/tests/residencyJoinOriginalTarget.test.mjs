import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { createResidencyLifecycle, RESIDENCY_PRODUCT_ID } from "../../node-red/custom-nodes/residency-c06/lib/residency-lifecycle.mjs";
import { resolveResidencyJoinTarget } from "../../node-red/custom-nodes/residency-c06/lib/residency-join-target.mjs";

const uuid = n => "00000003-0000-4000-8000-" + String(n).padStart(12, "0");
const selection = { targetKind: "EXISTING_GAME", gameId: uuid(11), startsAt: "2030-12-03T11:00:00+03:00", durationMinutes: 90 };
const now = Date.parse("2030-12-03T07:00:00.000Z");
const actor = { tenantId: "fixture-tenant", userId: "fixture-owner" };
const bearer = uuid(2);
const studioId = uuid(3), roomId = uuid(4), exerciseId = uuid(5), masterServiceId = uuid(6);
const subServiceIds = [uuid(7)];
const basePriceMinor = 137500;
const snapshot = { ...selection, providerClientId: bearer, exerciseId, stationId: studioId, roomId, masterServiceId,
  subServiceIds, shareCount: 4, basePriceMinor, currency: "RUB" };
const exercise = { id: exerciseId, studioId, roomId, timeFrom: "2030-12-03T08:00:00Z", timeTo: "2030-12-03T09:30:00Z",
  typeId: 1613, directionId: 4588, clientsCount: 2, maxClientsCount: 4 };
const game = { id: selection.gameId, maxPlayers: 4,
  booking: { date: "2030-12-03", timeFrom: "11:00", timeTo: "12:30", studioId, roomId, masterServiceId,
    subServiceIds, vivaExerciseId: exerciseId }, metadata: { splitPayment: { enabled: true, vivaExerciseId: exerciseId, shareAmountMinor: basePriceMinor } } };
const sources = { async profile() { return { clientId: bearer }; },
  async readGames(id) { return id === game.id ? [game] : []; },
  async price() { return { [subServiceIds[0]]: { currency: "RUB", total: 5500 } }; },
  async exercise(id) { return id === exercise.id ? exercise : null; } };
const resolve = (overrides = {}) => resolveResidencyJoinTarget(selection, { ...sources, ...overrides }, () => now);

test("JOIN resolution reads the exact game, Viva exercise and verified holder", async () => {
  assert.deepEqual(await resolve(), snapshot);
  for (const overrides of [
    { readGames: async () => [game, game] },
    { readGames: async () => [{ ...game, status: "DELETED" }] },
    { readGames: async () => [{ ...game, booking: { ...game.booking, exerciseId: uuid(99) } }] },
    { exercise: async () => ({ ...exercise, clientsCount: 4 }) },
    { exercise: async () => ({ ...exercise, room: { id: uuid(99) } }) },
    { exercise: async () => ({ ...exercise, typeId: 839, directionId: 2617 }) },
    { exercise: async () => ({ ...exercise, timeTo: "2030-12-03T09:00:00Z" }) },
  ]) assert.equal(await resolve(overrides), null);
  await assert.rejects(() => resolve({ price: async () => ({ [subServiceIds[0]]: { total: 5500, cost: 5600, currency: "RUB" } }) }),
    /RESIDENCY_JOIN_PRICE_UNVERIFIED/);
});

test("JOIN uses the game's persisted share and only cross-checks the scoped Viva court tariff", async () => {
  const price = async () => ({ [subServiceIds[0]]: { from: 5500, to: null,
    calculation: { [subServiceIds[0]]: { basePrice: { valueFrom: 5500, valueTo: null, applied: [{ valueFrom: 5500 }] } } } } });
  assert.deepEqual(await resolve({ price, priceCurrency: "RUB" }), snapshot);
  for (const value of [undefined, 125000]) {
    const row = { ...game, metadata: { splitPayment: { ...game.metadata.splitPayment, shareAmountMinor: value } } };
    await assert.rejects(() => resolve({ price, priceCurrency: "RUB", readGames: async () => [row] }), /RESIDENCY_JOIN_PRICE_UNVERIFIED/);
  }
  await assert.rejects(() => resolve({ price: async () => ({ [subServiceIds[0]]: {
    from: 5500, calculation: { [subServiceIds[0]]: { basePrice: { valueFrom: 5600 } } },
  } }) }), /RESIDENCY_JOIN_PRICE_UNVERIFIED/);
});

test("JOIN binds the stored midnight game to the exact Viva exercise and start-day tariff", async () => {
  const target = { ...selection, startsAt: "2030-12-31T23:00:00+03:00", durationMinutes: 60 };
  const midnightGame = { ...game, booking: { ...game.booking, date: "2030-12-31", timeFrom: "23:00", timeTo: "00:00" } };
  const midnightExercise = { ...exercise, timeFrom: "2030-12-31T20:00:00Z", timeTo: "2031-01-01T00:00:00+03:00" };
  const priceReads = [];
  const resolveTarget = (selected, row, detail) => resolveResidencyJoinTarget(selected, {
    ...sources,
    readGames: async () => [row],
    exercise: async () => detail,
    async price(window) { priceReads.push(window); return sources.price(); },
  }, () => now);
  assert.deepEqual(await resolveTarget(target, midnightGame, midnightExercise), { ...snapshot, ...target });
  assert.deepEqual(priceReads, [{ stationId: studioId, roomId, masterServiceId, subServiceId: subServiceIds[0],
    date: "2030-12-31", fromTime: "23:00", toTime: "00:00" }]);
  assert.equal(await resolveTarget(target, midnightGame, { ...midnightExercise, timeTo: "2030-12-31T00:00:00+03:00" }), null);
  assert.equal(await resolveTarget({ ...target, durationMinutes: 90 },
    { ...midnightGame, booking: { ...midnightGame.booking, timeTo: "00:30" } },
    { ...midnightExercise, timeTo: "2031-01-01T00:30:00+03:00" }), null);
  assert.equal(priceReads.length, 1);
});

test("JOIN purchase stores the immutable server target before payment dispatch and repeats the same order", async () => {
  let persisted;
  let total = 5500;
  let paymentEffects = 0;
  const paidAt = new Date(now).toISOString();
  const validUntil = new Date(now + 30 * 86400000).toISOString();
  const subscriptionId = uuid(8);
  const store = {
    async insertOrder(order) { persisted = structuredClone(order); return { ok: true }; },
    async updateOrder(_tenantId, _orderId, revision, next) {
      if (revision !== persisted.revision) return { ok: false };
      persisted = { ...structuredClone(next), revision: revision + 1 };
      return { ok: true };
    },
    async findOrderByKey(_, key) { return key === persisted?.idempotencyKeyHash ? structuredClone(persisted) : null; },
    async getOrder() { return structuredClone(persisted); },
    async findUnresolvedOrder() { return null; },
    async listUnresolvedOrders() { return []; },
    async claimJoinBooking(order, attempt) {
      if (order.revision !== persisted.revision || persisted.joinC06) return false;
      persisted = { ...persisted, joinC06: structuredClone(attempt), revision: persisted.revision + 1 };
      return true;
    },
  };
  const returnUrl = "https://fixture.invalid/join-return";
  const core = createResidencyLifecycle({
    clock: { now: () => now }, sha256: value => createHash("sha256").update(value).digest("hex"),
    ids: { orderId: () => randomUUID(), eventId: () => randomUUID() }, store,
    config: { joinOriginalTarget: true, requireOriginalForSequentialReturn: true,
      returnTargets: { lk1game: { successUrl: returnUrl, failUrl: returnUrl } } },
    targets: { async owns(id) { return id === bearer; },
      resolveGameJoin: () => resolve({
        readGames: async () => [{ ...game, metadata: { splitPayment: {
          ...game.metadata.splitPayment, shareAmountMinor: Math.round(total * 100 / 4),
        } } }],
        price: async () => ({ [subServiceIds[0]]: { currency:"RUB", total } }),
      }) },
    catalog: { async read() { return { productId: RESIDENCY_PRODUCT_ID, priceMinor: 79000, termDays: 30,
      title: "Тестовое резидентство", currency: "RUB", checkedAt: new Date(now).toISOString() }; } },
    discounts: { async quote() { return { totalMinor: 79000, discountLines: [] }; } },
    status: { async read() { return { state: "NONE" }; } },
    payments: { async create({ successUrl, requireCausalPayment }) {
      assert.equal(requireCausalPayment, true);
      assert.equal(new URL(successUrl).searchParams.get("phResidencyOrder"), persisted.orderId);
      assert.deepEqual(Object.fromEntries(Object.keys(snapshot).map(key => [key, persisted.originalTarget[key]])), snapshot);
      assert.match(persisted.originalTarget.targetDigest, /^[a-f0-9]{64}$/);
      paymentEffects += 1;
      return { status: "PENDING", providerTransactionId: uuid(9), amountMinor: 79000,
        paymentUrl: "https://bank.invalid/payment", expiresAt: new Date(now + 600000).toISOString() };
    }, async read() { return { status:"PAID", amountMinor:79000, paidAt, providerTransactionId:uuid(9) }; } },
    activation: {
      async findInstance() { return { clientSubscriptionId:subscriptionId, purchasedAt:paidAt }; },
      async readPaidRight() { return { state:"ACTIVE", validFrom:paidAt, validUntil, proofExpiresAt:new Date(now + 30000).toISOString() }; },
      async read() { return { state:"ACTIVE", validFrom:paidAt, validUntil }; },
    },
  });
  const command = { ...actor, mode: "NEW", returnTarget: "lk1game", idempotencyKey: "fixture-idempotency-key",
    expectedTotalMinor: 79000, expectedProductId: RESIDENCY_PRODUCT_ID, expectedActivityPriceMinor:basePriceMinor, selection };
  const first = await core.createOrder(command);
  assert.equal(first.order.state, "PENDING_PAYMENT");
  const repeat = await core.createOrder(command);
  assert.equal(repeat.order.orderId, first.order.orderId);
  assert.equal(repeat.idempotentReplay, true);
  await assert.rejects(() => core.createOrder({ ...command, selection: { ...selection, gameId: uuid(77) } }),
    { code: "RESIDENCY_IDEMPOTENCY_CONFLICT" });
  assert.equal(paymentEffects, 1);
  const location = { ...actor, orderId: first.order.orderId };
  const reconciled = await core.reconcile({ ...location, eventId: uuid(51), idempotencyKey: "fixture-reconcile-key" });
  assert.equal(reconciled.order.state, "ACTIVE");
  total = 5600;
  const changed = await core.getActivityReturn({ ...location, returnTarget:"lk1game" });
  assert.equal(changed.state,"ACTIVE");
  assert.equal(changed.activeSubscriptionId,null);
  assert.deepEqual(changed.joinActivity,{state:"PRICE_CHANGED",basePriceMinor:140000,currency:"RUB"});
  total = 5500;
  const operation = { ...location, gameId: selection.gameId, operationId: "lk-split-join-" + first.order.orderId.replaceAll("-", "") };
  const submit = { paymentMode: "subscription", paymentRef: first.order.orderId, clientSubscriptionId: subscriptionId, clientId: bearer,
    exerciseId, studioId, roomId, masterServiceId, subServiceIds, date: "2030-12-03", fromTime: "11:00", toTime: "12:30",
    durationMinutes: 90, shareCount: 4, sequentialQuote: { startsAt: selection.startsAt, durationMinutes: 90, basePriceMinor } };
  const results = await Promise.all([core.claimJoinBooking(operation, submit), core.claimJoinBooking(operation, submit)]);
  assert.equal(results.filter(result => result.claim).length, 1);
  const won = results.find(result => result.claim);
  assert.equal(won.claim.clientSubscriptionId,subscriptionId);
  assert.equal(won.claim.purchaseTransactionId,uuid(9));
  assert.equal(won.claim.gameId, selection.gameId);
  assert.equal(won.claim.targetDigest,persisted.originalTarget.targetDigest);
  const check = await core.claimJoinBooking(operation, submit);
  assert.equal(check.state,"UNKNOWN");
  assert.equal(check.operationId,won.operationId);
  assert.equal(check.paymentRef,won.paymentRef);
  assert.equal(check.claim,undefined);
  const reopened = await core.getActivityReturn({ ...location, returnTarget: "lk1game" });
  assert.equal(reopened.activeSubscriptionId, null);
  assert.equal(reopened.continuation.operationId, operation.operationId);
  persisted.joinC06.purchaseTransactionId = uuid(99);
  assert.deepEqual((await core.getActivityReturn({ ...location, returnTarget: "lk1game" })).continuation, { state: "UNKNOWN" });
  assert.equal(paymentEffects, 1);
});
