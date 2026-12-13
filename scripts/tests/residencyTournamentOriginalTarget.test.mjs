import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { createResidencyLifecycle, RESIDENCY_PRODUCT_ID } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle.mjs";
import { resolveResidencyTournamentTarget } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-tournament-target.mjs";
import { createResidencyLifecycleApi } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle-http.mjs";

const uuid = n => "00000003-0000-4000-8000-" + String(n).padStart(12, "0");
const selection = { targetKind: "TOURNAMENT", tournamentId: uuid(11), startsAt: "2030-12-03T08:00:00.000Z" };
const now = Date.parse("2030-12-03T07:00:00.000Z");
const actor = { tenantId: "fixture-tenant", userId: "fixture-owner" };
const bearer = uuid(2);
const studioId = uuid(3), roomId = uuid(4), exerciseId = uuid(5);
const publicMapping = { ...selection, stationId:studioId, roomId, exerciseId, directionId:2617, typeId:839,
  mappingRevision:12, cutoffAt:"2030-12-03T07:45:00.000Z", endsAt:"2030-12-03T09:30:00.000Z" };
const mapping = { ...publicMapping, checkoutKind: "ordinary" };
const snapshot = { ...publicMapping, providerClientId: bearer, durationMinutes: 90 };
const exercise = { id: exerciseId, studioId, roomId, timeFrom: selection.startsAt, timeTo: mapping.endsAt,
  typeId: 839, directionId: 2617 };
const sources = { async profile() { return { clientId: bearer }; },
  async readTournament(id) { return id === mapping.tournamentId ? mapping : null; },
  async exercise(id) { return id === exercise.id ? exercise : null; } };
const resolve = (overrides = {}) => resolveResidencyTournamentTarget(selection, { ...sources, ...overrides }, () => now);

test("ordinary tournament target requires exact CUP mapping and Viva exercise", async () => {
  assert.deepEqual(await resolve(), snapshot);
  for (const overrides of [
    { readTournament: async () => ({ ...mapping, checkoutKind:"resident-day" }) },
    { readTournament: async () => ({ ...mapping, directionId:7291 }),
      exercise:async()=>({ ...exercise,directionId:7291 }) },
    { readTournament: async () => ({ ...mapping, cutoffAt:"2030-12-03T07:00:00.000Z" }) },
    { readTournament: async () => ({ ...mapping, mappingRevision:undefined }) },
    { exercise: async () => ({ ...exercise, room: { id: uuid(99) } }) },
    { exercise: async () => ({ ...exercise, timeTo: "2030-12-03T09:00:00Z" }) },
  ]) assert.equal(await resolve(overrides), null);
});

test("ordinary tournament purchase stores the immutable mapped target before payment dispatch", async () => {
  let persisted;
  let paymentEffects = 0;
  let mapped = mapping;
  const paidAt = new Date(now).toISOString();
  const validUntil = new Date(now + 30 * 86400000).toISOString();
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
  };
  const returnUrl = "https://fixture.invalid/tournament-return";
  const core = createResidencyLifecycle({
    clock: { now: () => now }, sha256: value => createHash("sha256").update(value).digest("hex"),
    ids: { orderId: () => randomUUID(), eventId: () => randomUUID() }, store,
    config: { tournamentOriginalTarget: true, requireOriginalForSequentialReturn: true,
      returnTargets: { lk1tournament: { successUrl: returnUrl, failUrl: returnUrl } } },
    targets: { async owns(id) { return id === bearer; },
      resolveTournament: () => resolve({ readTournament: async () => mapped }) },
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
      async findInstance() { return { clientSubscriptionId:uuid(10), purchasedAt:paidAt }; },
      async readPaidRight() { return { state:"ACTIVE", validFrom:paidAt, validUntil, proofExpiresAt:new Date(now + 30000).toISOString() }; },
      async read() { return { state:"ACTIVE", validFrom:paidAt, validUntil }; },
    },
  });
  const command = { ...actor, mode: "NEW", returnTarget: "lk1tournament", idempotencyKey: "fixture-idempotency-key",
    expectedTotalMinor: 79000, expectedProductId: RESIDENCY_PRODUCT_ID, selection };
  const first = await core.createOrder(command);
  assert.equal(first.order.state, "PENDING_PAYMENT");
  const repeat = await core.createOrder(command);
  assert.equal(repeat.order.orderId, first.order.orderId);
  assert.equal(repeat.idempotentReplay, true);
  await assert.rejects(() => core.createOrder({ ...command, selection: { ...selection, tournamentId: uuid(77) } }),
    { code: "RESIDENCY_IDEMPOTENCY_CONFLICT" });
  const request = { method: "GET", path: "/lk/residency/orders/" + first.order.orderId,
    actor, headers: { "x-residency-return-target": "lk1tournament" } };
  const api = createResidencyLifecycleApi({ createLifecycle: () => core, sequentialTournament: true });
  const returnView = await api.handle(request);
  assert.equal(returnView.statusCode, 200);
  assert.deepEqual(returnView.body.originalTarget, selection);
  assert.equal(returnView.body.activeSubscriptionId, null);
  assert.equal(returnView.body.payment.paymentUrl, null);
  const reconciled = await core.reconcile({ ...actor, orderId:first.order.orderId,
    eventId:uuid(12), idempotencyKey:"fixture-reconcile-key" });
  assert.equal(reconciled.order.state, "ACTIVE");
  const activated = await api.handle(request);
  assert.equal(activated.body.activeSubscriptionId, uuid(10));
  assert.deepEqual((await api.handle(request)).body, activated.body);
  mapped = { ...mapping, mappingRevision: mapping.mappingRevision + 1 };
  const remapped = await api.handle(request);
  assert.equal(remapped.body.state, "ACTIVE");
  assert.equal(remapped.body.activeSubscriptionId, null);
  assert.deepEqual(remapped.body.originalTarget, selection);
  assert.equal(paymentEffects, 1);
});
