import { createHash } from "node:crypto";
import { createResidencyLifecycleApi } from "../../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle-http.mjs";
import {
  createResidencyLifecycle, RESIDENCY_LIFECYCLE_CONTRACT, RESIDENCY_PRODUCT_ID,
} from "../../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle.mjs";

export const fixtureOrderId = n => "f0000000-0000-4000-8000-" + String(n).padStart(12, "0");
const createdAt = "2030-12-02T09:00:00.000Z";
const paidAt = "2030-12-02T09:03:00.000Z";
const validUntil = "2031-01-01T09:03:00.000Z";
const startsAt = "2030-12-03T14:00:00+03:00";
const amount = 79000;
const sha256 = value => createHash("sha256").update(value).digest("hex");
function sort(value) {
  if (Array.isArray(value)) return value.map(sort);
  return value && typeof value === "object"
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sort(value[key])]))
    : value;
}
const digest = value => sha256(JSON.stringify(sort(value)));
export const fixtureBuyer = { tenantId: "fixture-tenant", userId: "fixture-buyer", providerClientId: fixtureOrderId(20) };
export const fixtureCreateSelection = {
  targetKind: "NEW_GAME", slotId: "synthetic-slot-42", stationId: fixtureOrderId(31), roomId: fixtureOrderId(32),
  masterServiceId: fixtureOrderId(33), subServiceIds: [fixtureOrderId(34)], startsAt, durationMinutes: 60, shareCount: 4,
};
const training = { kind: "GROUP_TRAINING", exerciseId: "synthetic-group-42", startsAt: "2030-12-03T11:00:00.000Z" };
const createExtra = { targetDigest: digest({ selection: fixtureCreateSelection, providerClientId: fixtureBuyer.providerClientId }) };

function order(n, returnTarget, selection, payment, originalExtra) {
  const active = payment === "PAID";
  return {
    orderId: fixtureOrderId(n), tenantId: fixtureBuyer.tenantId, userId: fixtureBuyer.userId,
    idempotencyKeyHash: sha256("fixture-bank-return-" + n),
    requestHash: digest({ contract: RESIDENCY_LIFECYCLE_CONTRACT, productId: RESIDENCY_PRODUCT_ID, mode: "NEW",
      expectedTotalMinor: amount, expectedProductId: RESIDENCY_PRODUCT_ID, returnTarget, selection }),
    mode: "NEW", state: active ? "ACTIVE" : "PENDING_PAYMENT",
    product: { productId: RESIDENCY_PRODUCT_ID, title: "Тестовое резидентство", termDays: 30, currency: "RUB" },
    pricing: { baseAmountMinor: amount, totalMinor: amount, discountLines: [], currency: "RUB" },
    consent: { expectedTotalMinor: amount, productId: RESIDENCY_PRODUCT_ID, acceptedAt: createdAt },
    returnTarget, originalTarget: { ...selection, providerClientId: fixtureBuyer.providerClientId, ...originalExtra },
    payment: active ? { status: payment, providerTransactionId: fixtureOrderId(41), paidAt, lastCheckedAt: paidAt }
      : { status: payment, providerTransactionId: fixtureOrderId(42), lastCheckedAt: createdAt,
        paymentUrl: "https://example.invalid/fixture-checkout", expiresAt: "2030-12-02T09:25:00.000Z" },
    activation: active ? { state: "ACTIVE", attempts: 1, clientSubscriptionId: fixtureOrderId(51) } : { state: "DISPATCHING", attempts: 0 },
    residency: active ? { state: "ACTIVE", validFrom: paidAt, validUntil, observedAt: paidAt } : null,
    events: [], activeSlot: active ? null : 1, revision: active ? 4 : 2, createdAt, updatedAt: active ? paidAt : createdAt,
  };
}

export function createBankReturnFixture({ sequentialCreateReturn, withReadAuthorities = false } = {}) {
  const rows = new Map([
    [fixtureOrderId(1), order(1, "lk1game", fixtureCreateSelection, "PAID", createExtra)],
    [fixtureOrderId(2), order(2, "lk1training", training, "PAID", {
      stationId: fixtureOrderId(31), roomId: fixtureOrderId(32), durationMinutes: 60, typeId: 1, directionId: 1,
    })],
    [fixtureOrderId(3), order(3, "lk1game", fixtureCreateSelection, "UNKNOWN", createExtra)],
    [fixtureOrderId(4), order(4, "lk1game", fixtureCreateSelection, "PENDING", createExtra)],
    [fixtureOrderId(5), { ...order(5, "lk1game", fixtureCreateSelection, "PAID", createExtra), originalTarget: null }],
  ]);
  const effects = { writes: 0, rightReads: 0, raReads: 0 };
  const write = () => { effects.writes += 1; throw new Error("writes unavailable in fixture"); };
  const api = createResidencyLifecycleApi({
    sequentialCreateReturn,
    readRaBoostContext: async () => { effects.raReads += 1; return { ra: "fixture" }; },
    createLifecycle: actor => createResidencyLifecycle({
      clock: { now: () => Date.parse("2030-12-02T09:10:00.000Z") },
      ids: { orderId: write, eventId: write },
      sha256,
      store: {
        async getOrder(tenantId, userId, orderId) {
          const row = rows.get(orderId);
          return row?.tenantId === tenantId && row?.userId === userId ? structuredClone(row) : null;
        },
        insertOrder: write,
        updateOrder: write,
      },
      catalog: {},
      payments: { create: write, async read() {
        effects.rightReads += 1;
        return { status: "PAID", paidAt, providerTransactionId: fixtureOrderId(41), amountMinor: amount };
      } },
      activation: { activate: write, async findInstance() {
        effects.rightReads += 1;
        return { clientSubscriptionId: fixtureOrderId(51) };
      }, async readPaidRight() {
        effects.rightReads += 1;
        return { state: "ACTIVE", validFrom: paidAt, validUntil, proofExpiresAt: "2030-12-02T09:10:30.000Z" };
      } },
      discounts: {},
      status: {},
      targets: { async owns(id) { return actor.providerClientId === id; },
        ...(withReadAuthorities ? { async resolveGameCreate(selection) {
          effects.rightReads += 1;
          return { ...selection, providerClientId: actor.providerClientId };
        } } : {}) },
    }),
  });
  return { api, effects };
}
