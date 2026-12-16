import test from "node:test";
import assert from "node:assert/strict";
import { reconcileRosterWithViva, splitRosterBookings, hasUnpaidRosterEntry, heldInvoiceUrl } from "../../src/components/games/rosterSyncReconcile.ts";
import { resolveSubscriptionDecisionPresentation } from "../../src/utils/subscriptionDecisionUi.ts";
import type { PadelGamePlayer } from "../../src/utils/apiClient.ts";

const unpaid = { id: "seat", client: { id: "player" }, isCancelled: false, paymentType: "ON_PLACE",
  detailedPaymentType: "ON_PLACE", amountDue: { state: "UNPAID", paidKopecks: 0 } };

test("split sync keeps unpaid seats separate from real participants", () => {
  const valid = [{ paymentType: "ONE_TIME", visitConfirmed: false }, { clientSubscriptionId: "pass" },
    { ...unpaid, settled: true }, { ...unpaid, amountDue: { state: "PAID" } }];
  const snapshot = splitRosterBookings([unpaid, unpaid, ...valid], true, []);
  assert.deepEqual(snapshot.rows, valid);
  assert.deepEqual(snapshot.holds, [{ id: "player", bookingId: "seat" }]);
  assert.deepEqual(splitRosterBookings([unpaid], false, []).rows, [unpaid]);
  const player = { id: "player", source: "ADMIN", vivaBookingId: "seat" } as PadelGamePlayer;
  assert.ok(hasUnpaidRosterEntry(snapshot.holds, player));
  assert.ok(!hasUnpaidRosterEntry(snapshot.holds, { ...player, vivaBookingId: "another" }));
  const partner = { ...player, source: "PARTNER_API" as const };
  assert.deepEqual(splitRosterBookings([unpaid], true, [partner]).rows, [unpaid]);
  assert.ok(!hasUnpaidRosterEntry(snapshot.holds, partner));
});

test("unresolved invoice never suggests another payment or free entry", () => {
  for (const code of ["JOIN_INVOICE_NOT_FOUND", "JOIN_INVOICE_REVIEW"]) {
    const view = resolveSubscriptionDecisionPresentation({ action: "JOIN_GAME", requestedPaymentMode: "subscription",
      error: { status: 202, message: "", raw: { state: "PENDING_CONFIRMATION", details: { code } } } });
    assert.equal(view.kind, "PENDING_CONFIRMATION");
    assert.equal(view.retryable, false);
    assert.equal(view.continueWithoutSubscription, false);
    assert.match(view.message, /поддержку/);
  }
});

test("resume requires a live bill for the same actor and booking", () => {
  const { holds } = splitRosterBookings([unpaid], true, []);
  const bill = { clientId: "player", bookingId: "seat", paymentRef: "ref", transactionId: "bill", amountMinor: 122500, status: "PAYMENT_PENDING",
    paymentUrl: "https://pay.vivacrm.ru/fixture" };
  assert.equal(heldInvoiceUrl(holds, "player", bill, bill), bill.paymentUrl);
  for (const patch of [{ bookingId: "old" }, { status: "LEFT" }, { clientId: "other" },
    { paymentUrl: "https://other.invalid" }, { paymentRef: "changed" }]) {
    assert.equal(heldInvoiceUrl(holds, "player", bill, { ...bill, ...patch }), null);
  }
  assert.equal(heldInvoiceUrl(holds, "player", bill, null), null);
  const missing = { ...bill, transactionId: undefined };
  assert.equal(heldInvoiceUrl(holds, "player", missing, missing), null);
});

test("the public fallback supplies a seat marker without exposing billing data", async () => {
  const { readFileSync } = await import("node:fs");
  const normalize = new Function("msg", "flow",
    readFileSync("scripts/nodered_tournament_participants_nodes/fn_normalize_bookings_v2.js", "utf8"));
  const project = (payload: unknown[]) => normalize({ payload, statusCode: 200 }, { set() {} })[0].payload;
  const projected = project([{ ...unpaid, transactionId: "private", paymentUrl: "private" }]);
  assert.equal(projected[0].seatReserved, true);
  assert.equal(projected[0].status, undefined);
  assert.equal(splitRosterBookings(projected, false, []).rows.length, 1);
  const partner = { id: "partner:member", status: "CONFIRMED", source: "PARTNER_API", vivaBookingId: "seat",
    name: "Guest", membershipId: "member" } as PadelGamePlayer;
  const technical = { id: "player", source: "ADMIN", vivaBookingId: "seat", name: "Technical" } as PadelGamePlayer;
  const snapshot = splitRosterBookings(projected, true, [partner, technical]);
  assert.equal(snapshot.rows.length, 1);
  assert.equal(snapshot.holds.length, 0);
  const projectedRoster = reconcileRosterWithViva({ sourceParticipants: [partner, technical],
    vivaParticipants: [technical], leaveEvents: [] });
  assert.deepEqual(projectedRoster.mergedCandidates.map(p => p.id), [partner.id]);
  assert.doesNotMatch(JSON.stringify(projected), /amountDue|paymentType|private|transactionId/);
  const result = splitRosterBookings(projected, true, []);
  assert.equal(result.rows.length, 0);
  assert.deepEqual(result.holds, [{ id: "player", bookingId: "seat" }]);
  const paid = { ...unpaid, id: "second", paymentType: "ONE_TIME", amountDue: { state: "PAID" } };
  for (const rows of [[paid, unpaid], [unpaid, paid]]) {
    const next = project(rows);
    assert.equal(next[0].id, paid.id);
    assert.equal(next[0].seatReserved, undefined);
  }
});
