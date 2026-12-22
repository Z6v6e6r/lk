import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

type Msg = Record<string, any>;

function run(fileName: string, msg: Msg, options: {
  global?: Record<string, unknown>;
  flow?: Record<string, unknown>;
} = {}) {
  const source = fs.readFileSync(`scripts/nodered_games_nodes/${fileName}`, "utf8");
  const globalValues = { ...(options.global || {}) };
  const flowValues = { ...(options.flow || {}) };
  const context = (values: Record<string, unknown>) => ({
    get(key: string) { return values[key]; },
    set(key: string, value: unknown) { values[key] = value; },
  });
  const result = new Function("msg", "global", "flow", source)(
    msg,
    context(globalValues),
    context(flowValues),
  );
  return { result: result as any[], globalValues, flowValues };
}

function finishReceiptAfterFenceRelease(msg: Msg) {
  const release = run("../nodered_organizer_handoff_nodes/fn_leave_release_build.js", msg).result[0];
  assert.ok(release.payload[0]["membershipMutation.operationKey"]);
  release.payload = { acknowledged: true, matchedCount: 0 };
  const acknowledged = run("../nodered_organizer_handoff_nodes/fn_leave_release_ack.js", release).result[0];
  return run("fn_split_leave_finalize.js", acknowledged).result[0];
}

function selfGame(overrides: Msg = {}) {
  return {
    id: "game-1",
    updatedAt: "2026-08-01T09:00:00.000Z",
    archived: false,
    organizer: { id: "client-3", phone: "79990000003", name: "Organizer" },
    participants: [
      { id: "client-1", phone: "79990000001", status: "CONFIRMED" },
      { id: "client-2", phone: "79990000002", status: "CONFIRMED" },
    ],
    waitlist: [],
    participantPhones: ["79990000001", "79990000002"],
    waitlistPhones: [],
    invitedPhones: [],
    allRelatedPhones: ["79990000001", "79990000002", "79990000003"],
    booking: { bookingId: "booking-1", exerciseId: "exercise-1" },
    metadata: {
      organizerId: "client-3",
      organizerPhoneNorm: "79990000003",
      splitPayment: {
        vivaExerciseId: "exercise-1",
        organizerBookingId: "booking-1",
        payments: [{
          clientId: "client-1",
          phoneNorm: "79990000001",
          bookingId: "booking-1",
          clientSubscriptionId: "subscription-1",
          subscriptionVisitCount: 1,
          status: "PAID",
        }],
      },
    },
    ...overrides,
  };
}

function subscriptionRow(visitsLeft: number, bookingId = "booking-1", cancelled = false) {
  return {
    subscriptionId: "subscription-1",
    visitsLeft,
    bookings: cancelled ? [{ id: bookingId, isCancelled: true }] : [{ id: bookingId, isCancelled: false }],
  };
}

function prepareSelf(body: Msg = { reason: "PLAYER_LEFT", operationId: "leave-op-0001" }) {
  return run("fn_split_leave_prepare.js", {
    req: { params: { gameId: "game-1" } },
    payload: body,
    _splitCleanupAuth: {
      verified: true,
      actorClientId: "client-1",
      actorPhoneNorm: "79990000001",
      authHeader: "Bearer user-token",
    },
  }).result[0];
}

function authorizeSelf(game = selfGame(), body: Msg = {}) {
  const prepared = prepareSelf(Object.keys(body).length > 0 ? body : undefined);
  prepared.payload = [game];
  const result = run("fn_split_leave_authorize.js", prepared).result;
  return result[0] || result[3] || result[4];
}

test("self leave derives actor and booking only from verified profile plus game", () => {
  const prepared = prepareSelf({
    reason: "PLAYER_LEFT",
    operationId: "leave-op-0001",
    clientId: "spoofed-client",
  });
  assert.equal(prepared._splitLeaveCtx.mode, "SELF");
  assert.equal(prepared._splitLeaveCtx.actorClientId, "client-1");
  assert.equal(prepared._splitLeaveCtx.operationId, "self-leave:game-1:client-1");

  prepared.payload = [selfGame()];
  const authorized = run("fn_split_leave_authorize.js", prepared).result[0];
  assert.deepEqual(authorized._splitLeaveCtx.initialBookingIds, ["booking-1"]);
  assert.equal(authorized._splitLeaveCtx.targetClientId, "client-1");
  assert.equal(authorized._splitLeaveCtx.upstreamAuthHeader, "Bearer user-token");
});

test("self leave ignores caller supplied operationId and keeps one deterministic key", () => {
  const first = prepareSelf({ operationId: "caller-operation-1" });
  const second = prepareSelf({ operationId: "different-operation-2" });
  assert.equal(first._splitLeaveCtx.operationId, "self-leave:game-1:client-1");
  assert.equal(second._splitLeaveCtx.operationId, first._splitLeaveCtx.operationId);
  assert.notEqual(first._splitLeaveCtx.claimToken, second._splitLeaveCtx.claimToken);
});

test("legacy target removal is a separate organizer-only branch bound to a linked booking", () => {
  const prepared = prepareSelf({
    reason: "ORGANIZER_REMOVED",
    operationId: "leave-op-0002",
    bookingIds: ["booking-2"],
    clientId: "spoofed-client",
  });
  const game = selfGame();
  game.organizer = { id: "client-1", phone: "79990000001", name: "Organizer" };
  game.metadata.organizerId = "client-1";
  game.metadata.organizerPhoneNorm = "79990000001";
  game.metadata.splitPayment.payments.push({
    clientId: "client-2",
    phoneNorm: "79990000002",
    bookingId: "booking-2",
    status: "PAID",
  });
  prepared.payload = [game];
  const authorized = run("fn_split_leave_authorize.js", prepared, {
    global: { vivacrm_access_token: "server-context-token" },
  }).result[0];
  assert.equal(authorized._splitLeaveCtx.mode, "ORGANIZER_TARGET");
  assert.equal(authorized._splitLeaveCtx.targetClientId, "client-2");
  assert.deepEqual(authorized._splitLeaveCtx.initialBookingIds, ["booking-2"]);
  assert.equal(authorized._splitLeaveCtx.upstreamAuthHeader, "Bearer server-context-token");
  assert.ok(authorized._splitLeaveCtx.membershipVersion);
  const organizerStarted = run("fn_split_leave_operation_start.js", structuredClone(authorized)).result[0];
  assert.equal(organizerStarted.payload[1].$setOnInsert.membershipVersion, authorized._splitLeaveCtx.membershipVersion);
  assert.deepEqual(organizerStarted.payload[1].$setOnInsert.bookingIds, ["booking-2"]);

  const participantPrepared = prepareSelf({
    reason: "ORGANIZER_REMOVED",
    operationId: "leave-op-0003",
    bookingIds: ["booking-2"],
  });
  participantPrepared._splitLeaveCtx.actorClientId = "client-2";
  participantPrepared._splitLeaveCtx.actorPhoneNorm = "79990000002";
  participantPrepared.payload = [game];
  const forbidden = run("fn_split_leave_authorize.js", participantPrepared, {
    global: { vivacrm_access_token: "server-context-token" },
  }).result;
  assert.equal(forbidden[0], null);
  assert.equal(forbidden[1].statusCode, 403);

});

test("self mode rejects organizer identity", () => {
  const prepared = prepareSelf();
  const game = selfGame();
  game.organizer = { id: "client-1", phone: "79990000001" };
  game.metadata.organizerId = "client-1";
  game.metadata.organizerPhoneNorm = "79990000001";
  prepared.payload = [game];
  const result = run("fn_split_leave_authorize.js", prepared).result;
  assert.equal(result[0], null);
  assert.equal(result[1].statusCode, 409);
});

test("organizer retry uses the same canonical payment and participant generation", () => {
  const prepared = prepareSelf({ reason: "ORGANIZER_REMOVED", bookingIds: ["booking-2"] });
  const game = selfGame();
  game.organizer = { id: "client-1", phone: "79990000001" };
  game.metadata.organizerId = "client-1";
  game.metadata.organizerPhoneNorm = "79990000001";
  game.participants[1].membershipId = "member-client-2";
  game.metadata.splitPayment.payments.push({
    clientId: "client-2",
    phoneNorm: "79990000002",
    bookingId: "booking-2",
    status: "LEFT",
  });
  prepared.payload = [game];
  const authorized = run("fn_split_leave_authorize.js", prepared, {
    global: { vivacrm_access_token: "service-token" },
  }).result[0];
  const started = run("fn_split_leave_operation_start.js", structuredClone(authorized)).result[0];
  assert.ok(started);
  assert.equal(started.payload[1].$setOnInsert.membershipVersion, authorized._splitLeaveCtx.membershipVersion);
  const hydrated = run("fn_split_leave_retry_hydrate.js", {
    _splitLeaveCtx: {
      operationKey: `game-1:${authorized._splitLeaveCtx.operationId}`,
      operationId: authorized._splitLeaveCtx.operationId,
      operationState: "VIVA_CONFIRMED",
      initialBookingIds: ["booking-2"],
      gameId: "game-1",
      targetClientId: "client-2",
      targetPhoneNorm: "79990000002",
      membershipVersion: authorized._splitLeaveCtx.membershipVersion,
      step: "local_apply",
    },
    payload: [game],
  }).result;
  assert.ok(hydrated[0]);
  assert.equal(hydrated[3], null);
  assert.equal(hydrated[0]._splitLeaveCtx.supersededByRejoin, undefined);

  const gameUpdate = run("fn_split_leave_game_update.js", hydrated[0]).result[0];
  const nextGameState = gameUpdate.payload[1].$set;
  assert.equal(nextGameState.participants.some((item: Msg) => item.id === "client-2"), false);
  assert.equal(nextGameState.participants.some((item: Msg) => item.id === "client-1"), true);
  const targetPayment = nextGameState.metadata.splitPayment.payments
    .find((item: Msg) => item.clientId === "client-2");
  assert.equal(targetPayment.status, "LEFT");
  assert.equal(targetPayment.leaveOperationId, authorized._splitLeaveCtx.operationId);

  const freshGame = { ...game, ...nextGameState };
  gameUpdate.payload = { acknowledged: true, matchedCount: 1 };
  const gameAck = run("fn_split_leave_game_ack.js", gameUpdate).result[0];
  gameAck.payload = [freshGame];
  const fenced = run("fn_split_leave_generation_fence.js", gameAck).result[0];
  assert.equal(fenced._splitLeaveCtx.supersededByRejoin, undefined);
  assert.equal(fenced._splitLeaveCtx.chatCleanupSkipped, true);

  const doneUpdate = run("fn_split_leave_operation_done.js", fenced).result[0];
  assert.equal(doneUpdate.payload[1].$set.outcome, "REMOVED");
  doneUpdate.payload = { acknowledged: true, matchedCount: 1 };
  const doneAck = run("fn_split_leave_operation_done_ack.js", doneUpdate).result[0];
  const finalized = run("fn_split_leave_finalize.js", doneAck).result[0];
  assert.equal(finalized.statusCode, 200);
  assert.equal(finalized.payload.state, "DONE");
});

test("self leave fails before STARTED when one phone is linked to distinct strong client ids", () => {
  const game = selfGame();
  game.participants.push({ id: "client-foreign", phone: "79990000001", status: "CONFIRMED" });
  game.metadata.splitPayment.payments.push({
    clientId: "client-foreign",
    phoneNorm: "79990000001",
    bookingId: "booking-foreign",
    status: "PAID",
  });
  const prepared = prepareSelf();
  prepared.payload = [game];
  const result = run("fn_split_leave_authorize.js", prepared).result;
  assert.equal(result[0], null);
  assert.equal(result[3], undefined);
  assert.equal(result[4], undefined);
  assert.equal(result[1].statusCode, 409);
  assert.match(result[1].payload.message, /несколькими профилями/);
});

test("organizer target fails before STARTED when target phone links distinct client ids", () => {
  const game = selfGame();
  game.organizer = { id: "client-1", phone: "79990000001" };
  game.metadata.organizerId = "client-1";
  game.metadata.organizerPhoneNorm = "79990000001";
  game.metadata.splitPayment.payments.push(
    { clientId: "client-2", phoneNorm: "79990000002", bookingId: "booking-2", status: "PAID" },
    { clientId: "client-foreign", phoneNorm: "79990000002", bookingId: "booking-foreign", status: "PAID" },
  );
  game.participants.push({ id: "client-foreign", phone: "79990000002", status: "CONFIRMED" });
  const prepared = prepareSelf({ reason: "ORGANIZER_REMOVED", bookingIds: ["booking-2"] });
  prepared.payload = [game];
  const result = run("fn_split_leave_authorize.js", prepared, {
    global: { vivacrm_access_token: "service-token" },
  }).result;
  assert.equal(result[0], null);
  assert.equal(result[1].statusCode, 409);
  assert.match(result[1].payload.message, /несколькими профилями/);
});

test("game update never removes a distinct strong client id that shares the target phone", () => {
  const authorized = authorizeSelf();
  authorized._splitLeaveCtx.step = "local_apply";
  authorized._splitLeaveCtx.game.participants.push({
    id: "client-foreign",
    phone: "79990000001",
    status: "CONFIRMED",
  });
  authorized._splitLeaveCtx.game.metadata.splitPayment.payments.push({
    clientId: "client-foreign",
    phoneNorm: "79990000001",
    bookingId: "booking-foreign",
    status: "PAID",
  });
  const update = run("fn_split_leave_game_update.js", authorized).result[0].payload[1].$set;
  assert.deepEqual(update.participants.map((item: Msg) => item.id).sort(), ["client-2", "client-foreign"]);
  const foreignPayment = update.metadata.splitPayment.payments.find((item: Msg) => item.clientId === "client-foreign");
  assert.equal(foreignPayment.status, "PAID");
  assert.equal(foreignPayment.leaveOperationId, undefined);
});

test("verified Viva cancellation reaches local apply only after active and history read-back", () => {
  let msg = authorizeSelf();
  let out = run("fn_split_leave_router.js", msg).result;
  msg = out[0];
  assert.match(msg.url, /end-user\/api\/v1\/iSkq6G\/bookings\/booking-1\/cancel$/);

  msg.statusCode = 200;
  msg.payload = { cancellationOptions: { subscription: { available: true } } };
  out = run("fn_split_leave_router.js", msg, {
    global: { vivacrm_access_token: "server-token" },
  }).result;
  msg = out[0];
  assert.match(msg.url, /clients\/client-1\/subscriptions\?size=200$/);
  assert.equal(msg.method, "GET");

  msg.statusCode = 200;
  msg.payload = { content: [subscriptionRow(269)] };
  out = run("fn_split_leave_router.js", msg).result;
  msg = out[0];
  assert.equal(msg.method, "DELETE");
  assert.deepEqual(msg.payload, {});

  msg.statusCode = 200;
  msg.payload = {};
  out = run("fn_split_leave_router.js", msg).result;
  msg = out[0];
  assert.match(msg.url, /end-user\/api\/v2\/iSkq6G\/bookings\?size=1000$/);

  msg.statusCode = 200;
  msg.payload = { content: [] };
  out = run("fn_split_leave_router.js", msg).result;
  msg = out[0];
  assert.match(msg.url, /bookings\/history\?includeCanceled=true/);

  msg.statusCode = 200;
  msg.payload = { content: [{ id: "booking-1", isCancelled: true }] };
  out = run("fn_split_leave_router.js", msg, {
    global: { vivacrm_access_token: "server-token" },
  }).result;
  msg = out[0];
  assert.match(msg.url, /clients\/client-1\/subscriptions\?size=200$/);

  msg.statusCode = 200;
  msg.payload = { content: [subscriptionRow(270, "booking-1", true)] };
  out = run("fn_split_leave_router.js", msg).result;
  assert.equal(out[3]._splitLeaveCtx.step, "local_apply");
  assert.equal(out[3]._splitLeaveCtx.subscriptionReturnState, "RETURN_VERIFIED");
  assert.equal(out[3]._splitLeaveCtx.refundMessage, "Вернули занятие на абонемент.");
  assert.equal(out[1], null);
});

test("subscription cancellation stops before DELETE when the exact pre-return snapshot is missing", () => {
  let msg = authorizeSelf();
  msg = run("fn_split_leave_router.js", msg).result[0];
  msg.statusCode = 200;
  msg.payload = { cancellationOptions: { subscription: { available: true } } };
  msg = run("fn_split_leave_router.js", msg, {
    global: { vivacrm_access_token: "server-token" },
  }).result[0];
  assert.equal(msg.method, "GET");
  msg.statusCode = 200;
  msg.payload = { content: [{ subscriptionId: "subscription-1", visitsLeft: 269, bookings: [] }] };
  const blocked = run("fn_split_leave_router.js", msg).result;
  assert.equal(blocked[0], null);
  assert.equal(blocked[1].statusCode, 409);
  assert.equal(blocked[3], null);
  assert.match(blocked[1].payload.message, /активную запись/);
});

test("legacy leave with explicit visit evidence resolves one exact booking among three active subscriptions", () => {
  const game = selfGame();
  game.booking = { ...game.booking, durationMinutes: 60, timeFrom: "21:30", timeTo: "22:30" };
  delete game.metadata.splitPayment.payments[0].clientSubscriptionId;
  game.metadata.splitPayment.payments[0].subscriptionVisitCount = 1;
  game.metadata.splitPayment.payments[0].subscriptionProductId = "catalog-product-must-not-be-used";
  let msg = authorizeSelf(game);
  assert.equal(msg._splitLeaveCtx.clientSubscriptionId, null);
  assert.equal(msg._splitLeaveCtx.subscriptionVisitCount, 1);

  msg = run("fn_split_leave_router.js", msg).result[0];
  msg.statusCode = 200;
  msg.payload = { cancellationOptions: { subscription: { available: true } } };
  msg = run("fn_split_leave_router.js", msg, {
    global: { vivacrm_access_token: "server-token" },
  }).result[0];
  assert.equal(msg._splitLeaveCtx.step, "resolve_subscription_before");
  assert.match(msg.url, /clients\/client-1\/subscriptions\?size=200$/);

  msg.statusCode = 200;
  msg.payload = {
    content: [
      { subscriptionId: "client-subscription-sport", visitsLeft: 30, bookings: [] },
      { subscriptionId: "client-subscription-friendship", visitsLeft: 17, bookings: [{ id: "other-booking", isCancelled: false }] },
      { subscriptionId: "client-subscription-annual", visitsLeft: 269, bookings: [{ id: "booking-1", isCancelled: false }] },
    ],
  };
  const resolved = run("fn_split_leave_router.js", msg).result[0];
  assert.equal(resolved.method, "DELETE");
  assert.equal(resolved._splitLeaveCtx.clientSubscriptionId, "client-subscription-annual");
  assert.equal(resolved._splitLeaveCtx.expectedReturnCount, 1);
  assert.equal(resolved._splitLeaveCtx.subscriptionReturnChecks[0].clientSubscriptionId, "client-subscription-annual");
});

test("legacy subscription leave stays fail-closed when two subscriptions contain the booking", () => {
  const game = selfGame();
  game.booking = { ...game.booking, durationMinutes: 60 };
  delete game.metadata.splitPayment.payments[0].clientSubscriptionId;
  game.metadata.splitPayment.payments[0].subscriptionVisitCount = 1;
  let msg = authorizeSelf(game);
  msg = run("fn_split_leave_router.js", msg).result[0];
  msg.statusCode = 200;
  msg.payload = { cancellationOptions: { subscription: { available: true } } };
  msg = run("fn_split_leave_router.js", msg, {
    global: { vivacrm_access_token: "server-token" },
  }).result[0];
  msg.statusCode = 200;
  msg.payload = {
    content: [
      { subscriptionId: "client-subscription-a", visitsLeft: 10, bookings: [{ id: "booking-1", isCancelled: false }] },
      { subscriptionId: "client-subscription-b", visitsLeft: 20, bookings: [{ id: "booking-1", isCancelled: false }] },
    ],
  };
  const blocked = run("fn_split_leave_router.js", msg).result;
  assert.equal(blocked[0], null);
  assert.equal(blocked[1].statusCode, 409);
  assert.match(blocked[1].payload.message, /однозначно/);
});

test("unchanged subscription balance becomes RETURN_PENDING without a false refund claim", () => {
  const msg = authorizeSelf();
  msg._splitLeaveCtx.step = "verify_subscription_return";
  msg._splitLeaveCtx.vivaVerifiedAt = "2026-08-20T07:00:00.000Z";
  msg._splitLeaveCtx.vivaVerification = "active_absent_history_cancelled";
  msg._splitLeaveCtx.subscriptionReturnChecks = [{
    bookingId: "booking-1",
    clientSubscriptionId: "subscription-1",
    visitsLeftBefore: 269,
    expectedReturnCount: 1,
  }];
  msg.statusCode = 200;
  msg.payload = { content: [subscriptionRow(269, "booking-1", true)] };
  const pending = run("fn_split_leave_router.js", msg).result[3];
  assert.equal(pending._splitLeaveCtx.subscriptionReturnState, "RETURN_PENDING");
  assert.equal(pending._splitLeaveCtx.refundMessage, null);
  assert.match(pending._splitLeaveCtx.successMessage, /проверяется/);

  const gameUpdate = run("fn_split_leave_game_update.js", pending).result[0];
  const leaveOperation = gameUpdate.payload[1].$set.metadata.leaveOperations.at(-1);
  assert.equal(leaveOperation.state, "RETURN_PENDING");
  pending._splitLeaveCtx.gameApplyAcknowledged = true;
  pending._splitLeaveCtx.chatCleanupSkipped = true;
  const operationUpdate = run("fn_split_leave_operation_done.js", pending).result[0];
  assert.equal(operationUpdate.payload[1].$set.state, "RETURN_PENDING");
  assert.equal(operationUpdate.payload[1].$set.doneAt, undefined);
  operationUpdate.payload = { acknowledged: true, matchedCount: 1 };
  const finalized = run("fn_split_leave_finalize.js", operationUpdate, {
    global: { lkTournamentParticipantEpochV1: {} },
  }).result[0];
  assert.equal(finalized.statusCode, 202);
  assert.equal(finalized.payload.state, "RETURN_PENDING");
  assert.doesNotMatch(finalized.payload.message, /Вернули занятие/);
});

test("RETURN_PENDING retry performs read-only subscription verification and completes without another DELETE", () => {
  const msg = authorizeSelf();
  msg._splitLeaveCtx.operationKey = `game-1:${msg._splitLeaveCtx.operationId}`;
  msg.payload = [{
    _id: msg._splitLeaveCtx.operationKey,
    state: "RETURN_PENDING",
    bookingIds: ["booking-1"],
    clientSubscriptionId: "subscription-1",
    subscriptionVisitCount: 1,
    subscriptionReturnState: "RETURN_PENDING",
    subscriptionReturnChecks: [{
      bookingId: "booking-1",
      clientSubscriptionId: "subscription-1",
      visitsLeftBefore: 269,
      expectedReturnCount: 1,
    }],
  }];
  let routed = run("fn_split_leave_operation_route.js", msg, {
    global: { vivacrm_access_token: "server-token" },
  }).result[0];
  routed = run("fn_split_leave_router.js", routed, {
    global: { vivacrm_access_token: "server-token" },
  }).result[0];
  assert.equal(routed.method, "GET");
  assert.match(routed.url, /subscriptions\?size=200$/);
  routed.statusCode = 200;
  routed.payload = { content: [subscriptionRow(270, "booking-1", true)] };
  const verified = run("fn_split_leave_router.js", routed).result[3];
  assert.equal(verified._splitLeaveCtx.subscriptionReturnState, "RETURN_VERIFIED");
  const persisted = run("fn_split_leave_operation_viva_confirmed.js", verified).result[0];
  assert.equal(persisted.payload[0].state, "RETURN_PENDING");
  persisted.payload = { acknowledged: true, matchedCount: 1 };
  const acknowledged = run("fn_split_leave_operation_viva_ack.js", persisted).result;
  assert.equal(acknowledged[0], null);
  assert.ok(acknowledged[2]);
  acknowledged[2]._splitLeaveCtx.gameApplyAcknowledged = true;
  acknowledged[2]._splitLeaveCtx.chatCleanupSkipped = true;
  const done = run("fn_split_leave_operation_done.js", acknowledged[2]).result[0];
  assert.equal(done.payload[1].$set.state, "DONE");
});

test("requested refund method is selected only when the exact Viva option is available", () => {
  for (const requestedRefundMethod of ["CURRENCY", "DEPOSIT", "SERVICE"]) {
    let msg = authorizeSelf(selfGame(), { refundMethod: requestedRefundMethod });
    msg = run("fn_split_leave_router.js", msg).result[0];
    msg.statusCode = 200;
    msg.payload = {
      cancellationOptions: {
        money: { available: true },
        deposit: { available: true },
        subscription: { available: true },
      },
    };
    const cancellation = run("fn_split_leave_router.js", msg, {
      global: { vivacrm_access_token: "server-token" },
    }).result;
    let cancel = cancellation[0];
    if (requestedRefundMethod === "SERVICE") {
      assert.equal(cancel.method, "GET");
      assert.match(cancel.url, /subscriptions\?size=200$/);
      assert.equal(cancel._splitLeaveCtx.refundMessage, undefined);
      cancel.statusCode = 200;
      cancel.payload = { content: [subscriptionRow(269)] };
      cancel = run("fn_split_leave_router.js", cancel).result[0];
      assert.deepEqual(cancel.payload, {});
      assert.equal(cancel._splitLeaveCtx.refundMessage, undefined);
    } else {
      // This leaf fixture deliberately bypasses the durable journal. Monetary
      // dispatch requires a fresh exact CAS ACK, covered by the actual-node suite.
      assert.equal(cancel, null);
      assert.equal(cancellation[1].statusCode, 202);
      assert.equal(cancellation[1].payload.state, "RETRY_REQUIRED");
    }
  }

  let unavailable = authorizeSelf(selfGame(), { refundMethod: "DEPOSIT" });
  unavailable = run("fn_split_leave_router.js", unavailable).result[0];
  unavailable.statusCode = 200;
  unavailable.payload = { cancellationOptions: { money: { available: true } } };
  const rejected = run("fn_split_leave_router.js", unavailable).result;
  assert.equal(rejected[0], null);
  assert.equal(rejected[1].statusCode, 409);
});

test("active Viva row blocks every local mutation", () => {
  let msg = authorizeSelf();
  let out = run("fn_split_leave_router.js", msg).result;
  msg = out[0];
  msg.statusCode = 404;
  msg.payload = {};
  out = run("fn_split_leave_router.js", msg).result;
  msg = out[0];
  assert.match(msg.url, /bookings\?size=1000$/);
  msg.statusCode = 200;
  msg.payload = { content: [{ id: "booking-1", isCancelled: false }] };
  out = run("fn_split_leave_router.js", msg).result;
  assert.equal(out[3], null);
  assert.equal(out[1].statusCode, 422);
  assert.equal(out[1].payload.state, "VIVA_UNVERIFIED");
});

test("durable STARTED leave reports neutral pending state while background retry owns Viva recovery", () => {
  let msg = authorizeSelf();
  msg._splitLeaveCtx.operationState = "STARTED";
  msg._splitLeaveCtx.operationKey = "game-1:self-leave:game-1:client-1";
  msg._splitLeaveCtx.claimToken = "claim-1";
  let out = run("fn_split_leave_router.js", msg).result;
  msg = out[0];
  msg.statusCode = 404;
  msg.payload = {};
  out = run("fn_split_leave_router.js", msg).result;
  msg = out[0];
  msg.statusCode = 200;
  msg.payload = { content: [{ id: "booking-1", isCancelled: false }] };
  out = run("fn_split_leave_router.js", msg).result;
  assert.equal(out[0], null);
  assert.equal(out[1].statusCode, 202);
  assert.equal(out[1].payload.ok, true);
  assert.equal(out[1].payload.state, "IN_PROGRESS");
  assert.doesNotMatch(out[1].payload.message, /Viva/i);
});

test("same authenticated self actor can CAS-reclaim STARTED leave for another End User attempt", () => {
  const authorized = authorizeSelf();
  authorized._splitLeaveCtx.operationKey = `game-1:${authorized._splitLeaveCtx.operationId}`;
  authorized._splitLeaveCtx.claimToken = "new-user-claim";
  authorized.payload = [{
    _id: authorized._splitLeaveCtx.operationKey,
    operationId: authorized._splitLeaveCtx.operationId,
    state: "STARTED",
    mode: "SELF",
    actorClientId: "client-1",
    actorPhoneNorm: "79990000001",
    targetClientId: "client-1",
    targetPhoneNorm: "79990000001",
    claimToken: "previous-user-claim",
    claimLeaseUntil: "2099-01-01T00:00:00.000Z",
    bookingIds: ["booking-1"],
    membershipVersion: authorized._splitLeaveCtx.membershipVersion,
  }];

  const routed = run("fn_split_leave_operation_route.js", authorized).result;
  assert.ok(routed[3]);
  assert.equal(routed[3]._splitLeaveCtx.foregroundReclaim, true);
  const claim = run("fn_split_leave_operation_claim.js", routed[3]).result[0];
  assert.equal(claim.payload[0].claimToken, "previous-user-claim");
  assert.equal(claim.payload[0].claimLeaseUntil, undefined);
  assert.equal(claim.payload[1].$inc.foregroundRecoveryAttempts, 1);
});

test("different actor cannot reclaim an active STARTED self leave lease", () => {
  const authorized = authorizeSelf();
  authorized._splitLeaveCtx.operationKey = `game-1:${authorized._splitLeaveCtx.operationId}`;
  authorized._splitLeaveCtx.claimToken = "foreign-claim";
  authorized._splitLeaveCtx.actorClientId = "client-2";
  authorized._splitLeaveCtx.actorPhoneNorm = "79990000001";
  authorized.payload = [{
    _id: authorized._splitLeaveCtx.operationKey,
    state: "STARTED",
    mode: "SELF",
    actorClientId: "client-1",
    actorPhoneNorm: "79990000001",
    claimToken: "owner-claim",
    claimLeaseUntil: "2099-01-01T00:00:00.000Z",
    bookingIds: ["booking-1"],
    membershipVersion: authorized._splitLeaveCtx.membershipVersion,
  }];

  const routed = run("fn_split_leave_operation_route.js", authorized).result;
  assert.equal(routed[2].statusCode, 202);
  assert.equal(routed[2].payload.state, "IN_PROGRESS");
  assert.equal(routed[3], undefined);
});

test("Viva-confirmed leave releases the exact daily subscription operation before local apply", () => {
  const baseCtx = {
    operationId: "self-leave:game-1:client-1:generation-1",
    gameId: "game-1",
    targetClientId: "client-1",
    exerciseId: "exercise-1",
    initialBookingIds: ["booking-1"],
  };
  const find = run("fn_split_leave_daily_limit_find.js", {
    _splitLeaveCtx: { ...baseCtx },
  }).result[0];
  assert.deepEqual(find.payload, {
    tenantKey: "iSkq6G",
    actorClientId: "client-1",
    exerciseId: "exercise-1",
    $or: [{ bookingId: { $in: ["booking-1"] } }, { upstreamBookingId: { $in: ["booking-1"] } }],
  });

  find.payload = [{
    _id: "iSkq6G:subscription-1:2026-08-11",
    tenantKey: "iSkq6G",
    actorClientId: "client-1",
    exerciseId: "exercise-1",
    clientSubscriptionId: "subscription-1",
    bookingId: "booking-1",
    state: "CONFIRMED",
  }];
  const release = run("fn_split_leave_daily_limit_route.js", find).result[0];
  assert.equal(release.payload[0]._id, "iSkq6G:subscription-1:2026-08-11");
  assert.equal(release.payload[0].state, "CONFIRMED");
  assert.equal(release.payload[1].$set.state, "RELEASED");
  assert.equal(release.payload[1].$set.releaseSource, "GAME_LEAVE");
  assert.deepEqual(release.payload[1].$addToSet.releasedBookingIds.$each, ["booking-1"]);

  release.payload = { acknowledged: true, matchedCount: 1 };
  const acknowledged = run("fn_split_leave_daily_limit_ack.js", release).result;
  assert.ok(acknowledged[0]);
  assert.equal(acknowledged[0]._splitLeaveCtx.dailyLimitReleaseOutcome, "RELEASED");
  assert.equal(acknowledged[2], null);
});

test("daily limit release is idempotent, skips money bookings, and fails closed on ambiguity", () => {
  const ctx = {
    operationId: "self-leave:game-1:client-1:generation-1",
    gameId: "game-1",
    targetClientId: "client-1",
    exerciseId: "exercise-1",
    initialBookingIds: ["booking-1"],
  };
  const noClaim = run("fn_split_leave_daily_limit_route.js", {
    _splitLeaveCtx: { ...ctx },
    payload: [],
  }).result;
  assert.ok(noClaim[1]);
  assert.equal(noClaim[1]._splitLeaveCtx.dailyLimitReleaseOutcome, "NOT_APPLICABLE");

  const alreadyReleased = run("fn_split_leave_daily_limit_route.js", {
    _splitLeaveCtx: { ...ctx },
    payload: [{
      _id: "daily-1",
      bookingId: "booking-1",
      state: "RELEASED",
      releasedBookingIds: ["booking-1"],
    }],
  }).result;
  assert.ok(alreadyReleased[1]);
  assert.equal(alreadyReleased[1]._splitLeaveCtx.dailyLimitReleaseOutcome, "ALREADY_RELEASED");

  const ambiguous = run("fn_split_leave_daily_limit_route.js", {
    _splitLeaveCtx: { ...ctx },
    payload: [{ _id: "daily-1" }, { _id: "daily-2" }],
  }).result;
  assert.equal(ambiguous[3].statusCode, 202);
  assert.equal(ambiguous[3].payload.state, "RETRY_REQUIRED");
});

test("self leave discovers a missing game bookingId from the exact active Viva exercise", () => {
  const game = selfGame();
  delete game.metadata.splitPayment.payments[0].bookingId;
  delete game.booking.bookingId;
  const authorized = authorizeSelf(game);
  assert.deepEqual(authorized._splitLeaveCtx.initialBookingIds, []);
  assert.equal(authorized._splitLeaveCtx.needsBookingDiscovery, true);

  let out = run("fn_split_leave_router.js", authorized).result;
  let msg = out[0];
  assert.match(msg.url, /bookings\?size=1000$/);

  msg.statusCode = 200;
  msg.payload = {
    content: [{
      id: "discovered-booking-1",
      exercise: { id: "exercise-1" },
      isCancelled: false,
    }],
  };
  out = run("fn_split_leave_router.js", msg).result;
  assert.equal(out[0], null, "cancellation must not start before durable STARTED");
  msg = out[4];
  assert.ok(msg);
  const operationId = msg._splitLeaveCtx.operationId;
  const started = run("fn_split_leave_operation_start.js", msg).result[0];
  assert.deepEqual(started.payload[1].$setOnInsert.bookingIds, ["discovered-booking-1"]);
  assert.equal(started.payload[1].$setOnInsert.membershipVersion, msg._splitLeaveCtx.membershipVersion);
  started.payload = [{
    _id: `game-1:${operationId}`,
    state: "STARTED",
    claimToken: started._splitLeaveCtx.claimToken,
    bookingIds: ["discovered-booking-1"],
    membershipVersion: started._splitLeaveCtx.membershipVersion,
    vivaTargetMode: "BOOKINGS",
  }];
  msg = run("fn_split_leave_operation_route.js", started).result[0];
  msg = run("fn_split_leave_router.js", msg).result[0];
  msg.statusCode = 200;
  msg.payload = { content: [{ id: "discovered-booking-1", exercise: { id: "exercise-1" }, isCancelled: false }] };
  msg = run("fn_split_leave_router.js", msg).result[0];
  assert.match(msg.url, /bookings\/discovered-booking-1\/cancel$/);
  assert.deepEqual(msg._splitLeaveCtx.initialBookingIds, ["discovered-booking-1"]);

  msg.statusCode = 200;
  msg.payload = { cancellationOptions: { subscription: { available: true } } };
  msg = run("fn_split_leave_router.js", msg, {
    global: { vivacrm_access_token: "server-token" },
  }).result[0];
  assert.match(msg.url, /subscriptions\?size=200$/);
  msg.statusCode = 200;
  msg.payload = { content: [subscriptionRow(269, "discovered-booking-1")] };
  msg = run("fn_split_leave_router.js", msg).result[0];
  assert.equal(msg.method, "DELETE");
  assert.deepEqual(msg.payload, {});
  msg.statusCode = 200;
  msg.payload = {};
  msg = run("fn_split_leave_router.js", msg).result[0];
  msg.statusCode = 200;
  msg.payload = { content: [] };
  msg = run("fn_split_leave_router.js", msg).result[0];
  msg.statusCode = 200;
  msg.payload = { content: [{ id: "discovered-booking-1", isCancelled: true }] };
  msg = run("fn_split_leave_router.js", msg, {
    global: { vivacrm_access_token: "server-token" },
  }).result[0];
  msg.statusCode = 200;
  msg.payload = { content: [subscriptionRow(270, "discovered-booking-1", true)] };
  const verified = run("fn_split_leave_router.js", msg).result[3];
  verified._splitLeaveCtx.operationKey = "game-1:self-leave:game-1:client-1";
  verified._splitLeaveCtx.operationState = "STARTED";
  const persisted = run("fn_split_leave_operation_viva_confirmed.js", verified).result[0];
  assert.deepEqual(persisted.payload[1].$set.bookingIds, ["discovered-booking-1"]);
  assert.equal(persisted.payload[1].$set.refundMessage, "Вернули занятие на абонемент.");
});

test("self leave without any exact active Viva booking is local-only and never promises a refund", () => {
  const game = selfGame();
  delete game.metadata.splitPayment.payments[0].bookingId;
  game.metadata.splitPayment.payments[0].paymentRef = "membership-1";
  delete game.booking.bookingId;
  let msg = authorizeSelf(game);
  msg = run("fn_split_leave_router.js", msg).result[0];
  msg.statusCode = 200;
  msg.payload = {
    content: [{ id: "other-booking", exercise: { id: "other-exercise" }, isCancelled: false }],
  };
  msg = run("fn_split_leave_router.js", msg).result[0];
  assert.match(msg.url, /bookings\/history/);
  msg.statusCode = 200;
  msg.payload = { content: [] };
  const verified = run("fn_split_leave_router.js", msg).result[4];
  assert.equal(verified._splitLeaveCtx.localOnlyNoBooking, true);
  assert.equal(verified._splitLeaveCtx.successMessage, "Вы вышли из игры");
  assert.equal(verified._splitLeaveCtx.refundMessage, undefined);

  const started = run("fn_split_leave_operation_start.js", verified).result[0];
  assert.equal(started.payload[1].$setOnInsert.vivaTargetMode, "NONE");
  assert.equal(started.payload[1].$setOnInsert.successMessage, "Вы вышли из игры");
});

test("local-only discovery fails if an active exact booking appears in history race window", () => {
  const game = selfGame();
  delete game.metadata.splitPayment.payments[0].bookingId;
  game.metadata.splitPayment.payments[0].paymentRef = "membership-1";
  delete game.booking.bookingId;
  let msg = authorizeSelf(game);
  msg = run("fn_split_leave_router.js", msg).result[0];
  msg.statusCode = 200;
  msg.payload = { content: [] };
  msg = run("fn_split_leave_router.js", msg).result[0];
  msg.statusCode = 200;
  msg.payload = {
    content: [{ id: "racing-booking", exercise: { id: "exercise-1" }, isCancelled: false }],
  };
  const out = run("fn_split_leave_router.js", msg).result;
  assert.equal(out[3], null);
  assert.equal(out[1].statusCode, 422);
  assert.equal(out[1].payload.state, "VIVA_UNVERIFIED");
});

test("exact active Viva exercise row without a booking id fails closed", () => {
  const game = selfGame();
  delete game.metadata.splitPayment.payments[0].bookingId;
  game.metadata.splitPayment.payments[0].paymentRef = "membership-1";
  delete game.booking.bookingId;
  let msg = authorizeSelf(game);
  msg = run("fn_split_leave_router.js", msg).result[0];
  msg.statusCode = 200;
  msg.payload = { content: [{ exercise: { id: "exercise-1" }, isCancelled: false }] };
  const out = run("fn_split_leave_router.js", msg).result;
  assert.equal(out[0], null);
  assert.equal(out[1].statusCode, 422);
  assert.equal(out[1].payload.state, "VIVA_UNVERIFIED");
});

test("already-applied operation reads durable DONE directly and remains idempotent", () => {
  const game = selfGame();
  const operationId = authorizeSelf(game)._splitLeaveCtx.operationId;
  game.metadata.leaveOperations = [{ operationId, state: "DONE" }];
  const authorized = authorizeSelf(game);
  assert.equal(authorized._splitLeaveCtx.localAlreadyApplied, true);
  assert.deepEqual(authorized.payload, { _id: `game-1:${operationId}` });
  authorized.payload = [{ _id: `game-1:${operationId}`, state: "DONE", successMessage: "Вы вышли из игры" }];
  const routed = run("fn_split_leave_operation_route.js", authorized).result;
  assert.deepEqual(routed.slice(0, 2), [null, null]);
  const completed = finishReceiptAfterFenceRelease(routed[4]);
  assert.equal(completed.statusCode, 200);
  assert.equal(completed.payload.state, "DONE");
});

test("local apply removes active roster while historical chat projection remains non-authoritative", () => {
  const authorized = authorizeSelf();
  authorized._splitLeaveCtx.operationKey = `game-1:${authorized._splitLeaveCtx.operationId}`;
  authorized._splitLeaveCtx.step = "local_apply";
  authorized._splitLeaveCtx.vivaVerifiedAt = "2026-08-01T09:01:00.000Z";
  const gameUpdate = run("fn_split_leave_game_update.js", authorized).result[0];
  const gameSet = gameUpdate.payload[1].$set;
  assert.deepEqual(gameSet.participants.map((item: Msg) => item.id), ["client-2"]);
  assert.equal(gameSet.organizer.id, "client-3");
  assert.deepEqual(gameSet.allRelatedPhones, ["79990000003", "79990000002"]);
  assert.equal(gameSet.metadata.splitPayment.payments[0].status, "LEFT");
  assert.equal(gameSet.metadata.leaveOperations[0].operationId, authorized._splitLeaveCtx.operationId);
  assert.equal(gameSet.metadata.selfRemovalAuditLog[0].status, "cancelled_in_viva");
  assert.equal(gameSet.metadata.selfRemovalAuditLog[0].verification, "active_absent_history_cancelled");
  assert.equal(gameUpdate.payload[1].$unset.resultRosterSnapshot, "");

  gameUpdate.payload = { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
  const gameAck = run("fn_split_leave_game_ack.js", gameUpdate).result[0];
  assert.deepEqual(gameAck.payload, { id: "game-1", archived: { $ne: true } });
  gameAck.payload = [{ ...authorized._splitLeaveCtx.game, ...gameSet, id: "game-1" }];
  const fenced = run("fn_split_leave_generation_fence.js", gameAck).result[0];
  assert.equal(fenced._splitLeaveCtx.chatCleanupSkipped, true);
  const doneUpdate = run("fn_split_leave_operation_done.js", fenced).result[0];
  assert.equal(doneUpdate.payload[0]._id, `game-1:${authorized._splitLeaveCtx.operationId}`);
  doneUpdate.payload = { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
  const doneAck = run("fn_split_leave_operation_done_ack.js", doneUpdate).result[0];
  const finalized = run("fn_split_leave_finalize.js", doneAck, {
    global: { lkTournamentParticipantEpochV1: { "exercise-1": 4, other: 9 } },
  });
  assert.equal(finalized.result[0].statusCode, 200);
  assert.equal(finalized.result[0].payload.state, "DONE");
  assert.deepEqual(finalized.globalValues.lkTournamentParticipantEpochV1, {
    "exercise-1": 5,
    other: 9,
  });
});

test("local apply invalidates a historical JOINED decision for the leaving phone", () => {
  const game = selfGame({
    metadata: {
      ...selfGame().metadata,
      joinResponses: {
        "79990000001": { status: "JOINED", playerId: "client-1" },
      },
    },
  });
  const authorized = authorizeSelf(game);
  authorized._splitLeaveCtx.step = "local_apply";
  const update = run("fn_split_leave_game_update.js", authorized).result[0].payload[1].$set;
  assert.equal(update.metadata.joinResponses["79990000001"].status, "DECLINED");
  assert.equal(
    update.metadata.joinResponses["79990000001"].operationId,
    authorized._splitLeaveCtx.operationId,
  );
  assert.match(update.metadata.joinResponses["79990000001"].leftAt, /^\d{4}-/);
});

test("local-only leave records no Viva booking target instead of a cancellation claim", () => {
  const game = selfGame();
  delete game.metadata.splitPayment.payments[0].bookingId;
  game.metadata.splitPayment.payments[0].paymentRef = "membership-1";
  delete game.booking.bookingId;
  const authorized = authorizeSelf(game);
  authorized._splitLeaveCtx.step = "local_apply";
  authorized._splitLeaveCtx.localOnlyNoBooking = true;
  authorized._splitLeaveCtx.vivaVerification = "no_active_booking_for_exercise";
  const update = run("fn_split_leave_game_update.js", authorized).result[0].payload[1].$set;
  assert.equal(update.metadata.selfRemovalAuditLog[0].status, "no_viva_booking_target");
  assert.equal(update.metadata.selfRemovalAuditLog[0].verification, "no_active_booking_for_exercise");
});

test("Viva-confirmed Mongo CAS miss returns retry-required instead of false success", () => {
  const authorized = authorizeSelf();
  authorized._splitLeaveCtx.step = "local_apply";
  authorized.payload = { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
  const result = run("fn_split_leave_operation_done.js", authorized).result[1];
  assert.equal(result.statusCode, 202);
  assert.equal(result.payload.state, "RETRY_REQUIRED");
});

test("durable STARTED record is written before Viva and only its owner proceeds", () => {
  const authorized = authorizeSelf();
  const start = run("fn_split_leave_operation_start.js", authorized).result[0];
  const [filter, update, options] = start.payload;
  assert.equal(filter._id, `game-1:${authorized._splitLeaveCtx.operationId}`);
  assert.equal(update.$setOnInsert.state, "STARTED");
  assert.equal(update.$setOnInsert.claimToken, start._splitLeaveCtx.claimToken);
  assert.match(update.$setOnInsert.claimLeaseUntil, /^2026-|^2027-/);
  assert.ok(
    Date.parse(update.$setOnInsert.claimLeaseUntil) - Date.parse(update.$setOnInsert.lastAttemptAt) <= 90_500,
    "foreground lease must hand off to the background worker promptly",
  );
  assert.deepEqual(options, { upsert: true });

  start.payload = { acknowledged: true, upsertedCount: 1, matchedCount: 0 };
  const find = run("fn_split_leave_operation_find.js", start).result[0];
  assert.deepEqual(find.payload, { _id: filter._id });

  find.payload = [{
    _id: filter._id,
    state: "STARTED",
    claimToken: find._splitLeaveCtx.claimToken,
    claimLeaseUntil: update.$setOnInsert.claimLeaseUntil,
  }];
  const owned = run("fn_split_leave_operation_route.js", find).result;
  assert.equal(owned[0]._splitLeaveCtx.step, "start_verify_active");
  assert.equal(owned[2], null);
  const preflight = run("fn_split_leave_router.js", owned[0]).result[0];
  assert.equal(preflight.method, "GET");
  assert.match(preflight.url, /end-user\/api\/v2\/iSkq6G\/bookings\?size=1000$/);

  const concurrent = authorizeSelf();
  concurrent._splitLeaveCtx.operationKey = filter._id;
  concurrent.payload = [{
    _id: filter._id,
    state: "STARTED",
    claimToken: "other-owner",
    claimLeaseUntil: new Date(Date.now() + 60_000).toISOString(),
  }];
  const blocked = run("fn_split_leave_operation_route.js", concurrent).result;
  assert.equal(blocked[0], null);
  assert.equal(blocked[2].statusCode, 202);
  assert.equal(blocked[2].payload.state, "IN_PROGRESS");
});

test("expired STARTED lease is taken over with an exact token-and-lease CAS", () => {
  const msg = authorizeSelf();
  msg._splitLeaveCtx.operationKey = "game-1:self-leave:game-1:client-1";
  const expiredAt = new Date(Date.now() - 60_000).toISOString();
  msg.payload = [{
    _id: msg._splitLeaveCtx.operationKey,
    state: "STARTED",
    claimToken: "stale-owner",
    claimLeaseUntil: expiredAt,
  }];
  const routed = run("fn_split_leave_operation_route.js", msg).result[3];
  const claim = run("fn_split_leave_operation_claim.js", routed).result[0];
  assert.deepEqual(claim.payload[0], {
    _id: msg._splitLeaveCtx.operationKey,
    state: "STARTED",
    claimToken: "stale-owner",
    claimLeaseUntil: { $lte: claim.payload[1].$set.lastAttemptAt },
  });
  claim.payload = { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
  const acknowledged = run("fn_split_leave_operation_claim_ack.js", claim).result[0];
  assert.equal(acknowledged._splitLeaveCtx.step, "start_verify_active");
});

test("VIVA_CONFIRMED is persisted before local mutation and a foreign live lease cannot overlap", () => {
  const msg = authorizeSelf();
  msg._splitLeaveCtx.operationKey = "game-1:self-leave:game-1:client-1";
  msg._splitLeaveCtx.operationState = "STARTED";
  msg._splitLeaveCtx.vivaVerifiedAt = "2026-08-01T09:05:00.000Z";
  const persist = run("fn_split_leave_operation_viva_confirmed.js", msg).result[0];
  assert.deepEqual(persist.payload[0], {
    _id: msg._splitLeaveCtx.operationKey,
    state: "STARTED",
    claimToken: msg._splitLeaveCtx.claimToken,
  });
  assert.equal(persist.payload[1].$set.state, "VIVA_CONFIRMED");
  assert.equal(persist.payload[1].$set.vivaConfirmedAt, "2026-08-01T09:05:00.000Z");
  assert.equal(persist.payload[1].$set.localApplyClaimToken, msg._splitLeaveCtx.claimToken);
  assert.equal(persist.payload[1].$inc.localApplyAttempts, 1);
  assert.ok(
    Date.parse(persist.payload[1].$set.localApplyLeaseUntil) - Date.parse(persist.payload[1].$set.lastAttemptAt) <= 90_500,
    "Viva-confirmed local synchronization must be retryable on the next worker interval",
  );

  const concurrent = authorizeSelf();
  concurrent._splitLeaveCtx.operationKey = msg._splitLeaveCtx.operationKey;
  concurrent.payload = [{
    _id: msg._splitLeaveCtx.operationKey,
    state: "VIVA_CONFIRMED",
    localApplyClaimToken: msg._splitLeaveCtx.claimToken,
    localApplyLeaseUntil: persist.payload[1].$set.localApplyLeaseUntil,
  }];
  const blocked = run("fn_split_leave_operation_route.js", concurrent).result;
  assert.equal(blocked[0], null);
  assert.equal(blocked[2].statusCode, 202);
  assert.equal(blocked[2].payload.state, "IN_PROGRESS");
});

test("stale Viva owner cannot confirm after claim takeover", () => {
  const staleOwner = authorizeSelf();
  staleOwner._splitLeaveCtx.operationKey = "game-1:self-leave:game-1:client-1";
  staleOwner._splitLeaveCtx.operationState = "STARTED";
  staleOwner._splitLeaveCtx.vivaVerifiedAt = "2026-08-01T09:05:00.000Z";
  const persist = run("fn_split_leave_operation_viva_confirmed.js", staleOwner).result[0];
  assert.equal(persist.payload[0].claimToken, staleOwner._splitLeaveCtx.claimToken);

  persist.payload = { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
  const ack = run("fn_split_leave_operation_viva_ack.js", persist).result;
  assert.equal(ack[0], null);
  assert.equal(ack[1].statusCode, 202);
  assert.equal(ack[1].payload.state, "RETRY_REQUIRED");
});

test("background retry atomically claims and increments an eligible local apply", () => {
  const expectedVersion = authorizeSelf()._splitLeaveCtx.membershipVersion;
  const selected = run("fn_split_leave_retry_select.js", {
    payload: [{
      _id: "operation-1",
      operationId: "self-leave:game-1:client-1",
      gameId: "game-1",
      exerciseId: "exercise-1",
      mode: "SELF",
      targetClientId: "client-1",
      targetPhoneNorm: "79990000001",
      bookingIds: ["booking-1"],
      membershipVersion: expectedVersion,
      state: "VIVA_CONFIRMED",
    }],
  }, { global: { vivacrm_access_token: "service-token" } }).result[0];
  assert.equal(selected.payload[0].state, "VIVA_CONFIRMED");
  assert.equal(selected.payload[0].localApplyAttempts.$lt, 20);
  assert.equal(selected.payload[1].$inc.localApplyAttempts, 1);
  assert.match(selected.payload[1].$set.localApplyClaimToken, /^retry-/);
  assert.ok(
    Date.parse(selected.payload[1].$set.localApplyLeaseUntil) - Date.parse(selected.payload[1].$set.lastAttemptAt) <= 90_500,
  );

  const lostRace = structuredClone(selected);
  lostRace.payload = { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
  assert.equal(run("fn_split_leave_retry_claim_ack.js", lostRace).result[0], null);

  selected.payload = { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
  const claimed = run("fn_split_leave_retry_claim_ack.js", selected).result[0];
  assert.deepEqual(claimed.payload, { id: "game-1", archived: { $ne: true } });
  claimed.payload = [selfGame()];
  const hydrated = run("fn_split_leave_retry_hydrate.js", claimed).result[0];
  assert.equal(hydrated._splitLeaveCtx.step, "local_apply");
  assert.equal(hydrated._splitLeaveCtx.backgroundRetry, true);
});

test("legacy local-only self membership without any anchor proceeds through a fresh snapshot generation", () => {
  // This shape used to dead end on a 409 while recording nothing, so a player
  // that the provider never billed could never leave the game. With no booking
  // or membership identifier left anywhere in the game there is nothing to
  // reconcile, so the frozen snapshot becomes the generation anchor.
  const game = selfGame();
  delete game.metadata.splitPayment.payments[0].bookingId;
  delete game.booking.bookingId;
  let msg = authorizeSelf(game);
  assert.equal(msg._splitLeaveCtx.membershipVersion, null);
  msg = run("fn_split_leave_router.js", msg).result[0];
  msg.statusCode = 200;
  msg.payload = { content: [] };
  msg = run("fn_split_leave_router.js", msg).result[0];
  msg.statusCode = 200;
  msg.payload = { content: [] };
  const result = run("fn_split_leave_router.js", msg).result;
  assert.equal(result[1], null);
  const operation = result[4];
  assert.ok(operation);
  assert.equal(operation._splitLeaveCtx.vivaTargetMode, "NONE");
  const started = run("fn_split_leave_operation_start.js", operation).result[0];
  const inserted = started.payload[1].$setOnInsert;
  assert.equal(inserted.membershipVersion, operation._splitLeaveCtx.membershipVersion);
  assert.deepEqual(inserted.bookingIds, []);
});

test("local-only self membership uses participant membershipId as its immutable generation", () => {
  const game = selfGame();
  game.participants[0].membershipId = "local:membership-generation-1";
  delete game.metadata.splitPayment.payments[0].bookingId;
  delete game.booking.bookingId;

  let msg = authorizeSelf(game);
  assert.ok(msg._splitLeaveCtx.membershipVersion);
  msg = run("fn_split_leave_router.js", msg).result[0];
  msg.statusCode = 200;
  msg.payload = { content: [] };
  msg = run("fn_split_leave_router.js", msg).result[0];
  msg.statusCode = 200;
  msg.payload = { content: [] };

  const verified = run("fn_split_leave_router.js", msg).result[4];
  assert.ok(verified);
  assert.equal(verified._splitLeaveCtx.localOnlyNoBooking, true);
  const started = run("fn_split_leave_operation_start.js", verified).result[0];
  assert.equal(
    started.payload[1].$setOnInsert.membershipVersion,
    verified._splitLeaveCtx.membershipVersion,
  );
  assert.equal(started.payload[1].$setOnInsert.vivaTargetMode, "NONE");
});

test("STARTED recovery is discoverable only when a service token exists", () => {
  const withoutToken = run("fn_split_leave_retry_query.js", {}, { global: {} }).result;
  assert.equal(withoutToken.payload.$or.length, 2);
  assert.equal(withoutToken.payload.$or[0].state, "VIVA_CONFIRMED");
  assert.equal(withoutToken.payload.$or[1].vivaTargetMode, "NONE");
  const withToken = run("fn_split_leave_retry_query.js", {}, {
    global: { vivacrm_access_token: "service-token" },
  }).result;
  assert.deepEqual(
    withToken.payload.$or.map((item: Msg) => item.state),
    ["VIVA_CONFIRMED", "RETURN_PENDING", "STARTED", "STARTED"],
  );
  assert.deepEqual(withToken.payload.$or[3].vivaTargetMode, { $ne: "NONE" });
});

test("STARTED retry rebuilds the exact booking queue before any Viva attempt", () => {
  const authorized = authorizeSelf();
  const selected = run("fn_split_leave_retry_select.js", {
    payload: [{
      _id: `game-1:${authorized._splitLeaveCtx.operationId}`,
      operationId: authorized._splitLeaveCtx.operationId,
      state: "STARTED",
      claimToken: "expired-owner",
      gameId: "game-1",
      exerciseId: "exercise-1",
      mode: "SELF",
      targetClientId: "client-1",
      targetPhoneNorm: "79990000001",
      bookingIds: ["booking-1"],
      membershipVersion: authorized._splitLeaveCtx.membershipVersion,
      vivaTargetMode: "BOOKINGS",
    }],
  }, { global: { vivacrm_access_token: "service-token" } }).result[0];
  assert.equal(selected.payload[0].state, "STARTED");
  assert.equal(selected.payload[1].$inc.recoveryAttempts, 1);
  assert.ok(
    Date.parse(selected.payload[1].$set.claimLeaseUntil) - Date.parse(selected.payload[1].$set.lastAttemptAt) <= 90_500,
    "background retry lease must remain shorter than the two-minute worker interval",
  );
  selected.payload = { acknowledged: true, matchedCount: 1 };
  const claimed = run("fn_split_leave_retry_claim_ack.js", selected).result[0];
  claimed.payload = [selfGame()];
  const hydrated = run("fn_split_leave_retry_hydrate.js", claimed, {
    global: { vivacrm_access_token: "service-token" },
  }).result[1];
  assert.equal(hydrated._splitLeaveCtx.step, "start_verify_active");
  assert.deepEqual(hydrated._splitLeaveCtx.bookingQueue, [{ bookingId: "booking-1", clientId: "client-1" }]);
  assert.equal(hydrated._splitLeaveCtx.upstreamAuthHeader, "Bearer service-token");
});

test("late retry preserves a newer rejoin generation without game or chat mutation", () => {
  const authorized = authorizeSelf();
  const rejoined = selfGame();
  rejoined.metadata.splitPayment.payments = [
    { ...rejoined.metadata.splitPayment.payments[0], status: "LEFT", leaveOperationId: authorized._splitLeaveCtx.operationId },
    {
      clientId: "client-1",
      phoneNorm: "79990000001",
      bookingId: "booking-2",
      status: "PAID",
    },
  ];
  const msg = {
    _splitLeaveCtx: {
      backgroundRetry: true,
      operationKey: `game-1:${authorized._splitLeaveCtx.operationId}`,
      operationId: authorized._splitLeaveCtx.operationId,
      operationState: "VIVA_CONFIRMED",
      claimToken: "retry-1",
      gameId: "game-1",
      targetClientId: "client-1",
      targetPhoneNorm: "79990000001",
      membershipVersion: authorized._splitLeaveCtx.membershipVersion,
      step: "local_apply",
    },
    payload: [rejoined],
  };
  const hydrated = run("fn_split_leave_retry_hydrate.js", msg).result;
  assert.equal(hydrated[0], null);
  assert.equal(hydrated[1], null);
  assert.equal(hydrated[3]._splitLeaveCtx.supersededByRejoin, true);
  const done = run("fn_split_leave_operation_done.js", hydrated[3]).result[0];
  assert.equal(done.payload[1].$set.outcome, "REJOIN_PRESERVED");
  assert.equal(done.payload[1].$push.transitions.$each[0].state, "SUPERSEDED");
});

test("STARTED retry cancels the persisted old Viva booking before preserving a newer rejoin", () => {
  const authorized = authorizeSelf();
  const rejoined = selfGame();
  rejoined.metadata.splitPayment.payments = [
    { ...rejoined.metadata.splitPayment.payments[0], status: "LEFT" },
    { clientId: "client-1", phoneNorm: "79990000001", bookingId: "booking-2", status: "PAID" },
  ];
  let msg: Msg = {
    _splitLeaveCtx: {
      backgroundRetry: true,
      operationKey: `game-1:${authorized._splitLeaveCtx.operationId}`,
      operationId: authorized._splitLeaveCtx.operationId,
      operationState: "STARTED",
      claimToken: "retry-started",
      gameId: "game-1",
      exerciseId: "exercise-1",
      mode: "SELF",
      targetClientId: "client-1",
      targetPhoneNorm: "79990000001",
      membershipVersion: authorized._splitLeaveCtx.membershipVersion,
      vivaTargetMode: "BOOKINGS",
      initialBookingIds: ["booking-1"],
      bookingQueue: [{ bookingId: "booking-1", clientId: "client-1" }],
      clientSubscriptionId: "subscription-1",
      subscriptionVisitCount: 1,
    },
    payload: [rejoined],
  };
  msg = run("fn_split_leave_retry_hydrate.js", msg, {
    global: { vivacrm_access_token: "service-token" },
  }).result[1];
  assert.equal(msg._splitLeaveCtx.localMutationDisabled, true);
  assert.equal(msg._splitLeaveCtx.step, "start_verify_active");
  msg = run("fn_split_leave_router.js", msg).result[0];
  msg.statusCode = 200;
  msg.payload = { content: [
    { id: "booking-1", clientId: "client-1", isCancelled: false },
    { id: "booking-2", clientId: "client-1", isCancelled: false },
  ] };
  msg = run("fn_split_leave_router.js", msg).result[0];
  assert.match(msg.url, /clients\/client-1\/bookings\/booking-1\/cancel$/);
  msg.statusCode = 200;
  msg.payload = { cancellationOptions: { subscription: { available: true } } };
  msg = run("fn_split_leave_router.js", msg, {
    global: { vivacrm_access_token: "service-token" },
  }).result[0];
  msg.statusCode = 200;
  msg.payload = { content: [subscriptionRow(269)] };
  msg = run("fn_split_leave_router.js", msg).result[0];
  msg.statusCode = 200;
  msg.payload = {};
  msg = run("fn_split_leave_router.js", msg).result[0];
  msg.statusCode = 200;
  msg.payload = { content: [{ id: "booking-2", clientId: "client-1", isCancelled: false }] };
  msg = run("fn_split_leave_router.js", msg).result[0];
  msg.statusCode = 200;
  msg.payload = { content: [{ id: "booking-1", clientId: "client-1", isCancelled: true }] };
  msg = run("fn_split_leave_router.js", msg, {
    global: { vivacrm_access_token: "service-token" },
  }).result[0];
  msg.statusCode = 200;
  msg.payload = { content: [subscriptionRow(270, "booking-1", true)] };
  const verified = run("fn_split_leave_router.js", msg).result[3];
  const persist = run("fn_split_leave_operation_viva_confirmed.js", verified).result[0];
  assert.equal(persist.payload[1].$set.state, "VIVA_CONFIRMED");
  persist.payload = { acknowledged: true, matchedCount: 1 };
  const ack = run("fn_split_leave_operation_viva_ack.js", persist).result;
  assert.equal(ack[0], null);
  assert.equal(ack[2]._splitLeaveCtx.supersededByRejoin, true);
  assert.equal(ack[2]._splitLeaveCtx.chatCleanupSkipped, true);
  const done = run("fn_split_leave_operation_done.js", ack[2]).result[0];
  assert.equal(done.payload[1].$set.outcome, "REJOIN_PRESERVED");
});

test("prior leave marker plus a newer generation never re-enters chat cleanup", () => {
  const authorized = authorizeSelf();
  const rejoined = selfGame();
  rejoined.metadata.leaveOperations = [{ operationId: authorized._splitLeaveCtx.operationId, state: "DONE" }];
  rejoined.metadata.splitPayment.payments = [
    { ...rejoined.metadata.splitPayment.payments[0], status: "LEFT" },
    { clientId: "client-1", phoneNorm: "79990000001", bookingId: "booking-2", status: "PAID" },
  ];
  const result = run("fn_split_leave_retry_hydrate.js", {
    _splitLeaveCtx: {
      operationKey: `game-1:${authorized._splitLeaveCtx.operationId}`,
      operationId: authorized._splitLeaveCtx.operationId,
      operationState: "VIVA_CONFIRMED",
      gameId: "game-1",
      targetClientId: "client-1",
      targetPhoneNorm: "79990000001",
      membershipVersion: authorized._splitLeaveCtx.membershipVersion,
    },
    payload: [rejoined],
  }).result;
  assert.equal(result[0], null);
  assert.equal(result[3]._splitLeaveCtx.supersededByRejoin, true);
  assert.equal(result[3]._splitLeaveCtx.chatCleanupSkipped, true);
});

test("fresh post-CAS generation fence preserves a rejoin and never emits chat mutation", () => {
  const authorized = authorizeSelf();
  authorized._splitLeaveCtx.gameApplyAcknowledged = true;
  authorized._splitLeaveCtx.operationKey = `game-1:${authorized._splitLeaveCtx.operationId}`;
  const rejoined = selfGame();
  rejoined.metadata.splitPayment.payments = [
    { ...rejoined.metadata.splitPayment.payments[0], status: "LEFT" },
    { clientId: "client-1", phoneNorm: "79990000001", bookingId: "booking-2", status: "PAID" },
  ];
  authorized.payload = [rejoined];
  const fenced = run("fn_split_leave_generation_fence.js", authorized).result;
  assert.equal(fenced[1], null);
  assert.equal(fenced[0]._splitLeaveCtx.supersededByRejoin, true);
  assert.equal(fenced[0]._splitLeaveCtx.chatCleanupSkipped, true);
  assert.equal(fenced[0].payload, undefined);
});

test("STARTED booking recovery does not consume a lease after its service token disappears", () => {
  const operation = {
    _id: "op-1",
    operationId: "self-leave:game-1:client-1:version",
    state: "STARTED",
    gameId: "game-1",
    vivaTargetMode: "BOOKINGS",
  };
  const blocked = run("fn_split_leave_retry_select.js", { payload: [operation] }, { global: {} }).result;
  assert.equal(blocked[0], null);
  assert.equal(blocked[1].payload.reason, "service_token_missing_before_claim");
  assert.equal(blocked[1]._splitLeaveCtx, undefined);

  const none = run("fn_split_leave_retry_select.js", {
    payload: [{ ...operation, vivaTargetMode: "NONE" }],
  }, { global: {} }).result[0];
  assert.equal(none.payload[0].state, "STARTED");
  assert.equal(none.payload[1].$inc.recoveryAttempts, 1);
});

test("STARTED NONE recovery needs no token but still persists VIVA_CONFIRMED before game CAS", () => {
  const authorized = authorizeSelf();
  const msg: Msg = {
    _splitLeaveCtx: {
      operationKey: `game-1:${authorized._splitLeaveCtx.operationId}`,
      operationId: authorized._splitLeaveCtx.operationId,
      operationState: "STARTED",
      claimToken: "retry-none",
      gameId: "game-1",
      exerciseId: "exercise-1",
      mode: "SELF",
      targetClientId: "client-1",
      targetPhoneNorm: "79990000001",
      membershipVersion: authorized._splitLeaveCtx.membershipVersion,
      vivaTargetMode: "NONE",
      initialBookingIds: [],
    },
    payload: [selfGame()],
  };
  const hydrated = run("fn_split_leave_retry_hydrate.js", msg, { global: {} }).result;
  assert.equal(hydrated[0], null);
  assert.equal(hydrated[1]._splitLeaveCtx.step, "local_apply");
  const routed = run("fn_split_leave_router.js", hydrated[1]).result;
  assert.equal(routed[3]._splitLeaveCtx.step, "local_apply");
  const persist = run("fn_split_leave_operation_viva_confirmed.js", routed[3]).result[0];
  assert.equal(persist.payload[1].$set.state, "VIVA_CONFIRMED");
});

test("durable operation records never persist bearer or auth headers", () => {
  const authorized = authorizeSelf();
  const started = run("fn_split_leave_operation_start.js", authorized).result[0];
  const serialized = JSON.stringify(started.payload);
  assert.doesNotMatch(serialized, /Bearer|authHeader|upstreamAuthHeader|user-token/i);
});

test("concurrent DONE matchedCount zero succeeds only after durable DONE read-back", () => {
  const msg = authorizeSelf();
  msg._splitLeaveCtx.operationKey = "game-1:self-leave:game-1:client-1";
  msg.payload = { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
  const ack = run("fn_split_leave_operation_done_ack.js", msg).result;
  assert.deepEqual(ack[1].payload, { _id: msg._splitLeaveCtx.operationKey });

  ack[1].payload = [{ _id: msg._splitLeaveCtx.operationKey, state: "DONE" }];
  const readback = run("fn_split_leave_operation_done_readback.js", ack[1]).result[0];
  const finalized = run("fn_split_leave_finalize.js", readback, {
    global: { lkTournamentParticipantEpochV1: {} },
  }).result[0];
  assert.equal(finalized.statusCode, 200);
  assert.equal(finalized.payload.state, "DONE");
});

test("persistence catch does not claim Viva was changed before confirmation", () => {
  const preViva = run("fn_split_leave_retry_response.js", {
    _splitLeaveCtx: {
      operationId: "self-leave:game-1:client-1",
      gameId: "game-1",
      operationState: "STARTED",
      step: "start_verify_active",
    },
    error: { message: "Mongo unavailable" },
  }).result[0];
  assert.equal(preViva.statusCode, 503);
  assert.equal(preViva.payload.ok, false);
  assert.equal(preViva.payload.state, "PERSISTENCE_UNAVAILABLE");
  assert.match(preViva.payload.message, /Viva не изменялась/);

  const postViva = run("fn_split_leave_retry_response.js", {
    _splitLeaveCtx: {
      operationId: "self-leave:game-1:client-1",
      gameId: "game-1",
      operationState: "VIVA_CONFIRMED",
    },
    error: { message: "Mongo unavailable" },
  }).result[0];
  assert.equal(postViva.statusCode, 202);
  assert.equal(postViva.payload.ok, true);
  assert.equal(postViva.payload.state, "RETRY_REQUIRED");
});

function phantomGame(): Msg {
  const game: Msg = selfGame();
  game.participants[0].source = "ADMIN";
  game.metadata.splitPayment.payments = [];
  return game;
}
function priorCancelledLeave(overrides: Msg = {}): Msg {
  const operationId = "self-leave:game-1:client-1:old-generation";
  return {
    _id: `game-1:${operationId}`, operationId, gameId: "game-1", exerciseId: "exercise-1",
    mode: "SELF", actorClientId: "client-1", targetClientId: "client-1",
    bookingIds: ["old-booking"], state: "RETURN_PENDING", outcome: "REMOVED",
    vivaVerification: "active_absent_history_cancelled", createdAt: "2026-08-01T08:00:00.000Z",
    lkAppliedAt: "2026-08-01T08:00:02.000Z", subscriptionReturnState: "RETURN_PENDING",
    ...overrides,
  };
}
function reconciliationDiscovery(game = phantomGame(), prior = priorCancelledLeave()): Msg {
  const msg = authorizeSelf(game);
  assert.equal(msg._splitLeaveCtx.step, "find_local_reconciliation_proof");
  assert.equal(msg.payload.targetClientId, "client-1");
  msg.payload = [prior];
  const routed = run("fn_split_leave_operation_route.js", msg).result[0];
  assert.ok(routed);
  return run("fn_split_leave_router.js", routed).result[0];
}
function completeReconciliationProof(msg: Msg): Msg {
  msg.statusCode = 200; msg.payload = { content: [], last: true, totalElements: 0 };
  msg = run("fn_split_leave_router.js", msg).result[0];
  assert.equal(msg.method, "GET");
  msg.statusCode = 200;
  msg.payload = { content: [
    { id: "old-booking", exerciseId: "exercise-1", clientId: "client-1", isCancelled: true },
    ...(msg._splitLeaveCtx.backgroundStartedRecovery
      ? [{ id: "other-active-booking", exerciseId: "exercise-1", clientId: "client-2", isCancelled: false }]
      : []),
  ], last: true };
  const result = run("fn_split_leave_router.js", msg).result;
  return result[4] || result[3];
}

test("repeated leave cleans phantom locally, keeps prior pending return and payment history unchanged", () => {
  const prior = priorCancelledLeave();
  const originalPrior = structuredClone(prior);
  const game = phantomGame();
  game.metadata.splitPayment.payments = [{ clientId: "client-1", status: "LEFT", bookingId: "old-booking", leaveOperationId: prior.operationId }];
  game.metadata.leaveOperations = [{ operationId: prior.operationId, state: "RETURN_PENDING" }];
  const msg = completeReconciliationProof(reconciliationDiscovery(game, prior));
  assert.equal(msg._splitLeaveCtx.vivaTargetMode, "NONE");
  assert.deepEqual(msg._splitLeaveCtx.initialBookingIds, []);
  assert.notEqual(msg._splitLeaveCtx.operationId, prior.operationId);
  let next = run("fn_split_leave_operation_start.js", msg).result[0];
  const inserted = structuredClone(next.payload[1].$setOnInsert);
  assert.equal(inserted.localReconciliation.priorOperationId, prior.operationId);
  assert.equal(inserted.clientSubscriptionId, null);
  next.payload = [inserted];
  next = run("fn_split_leave_operation_route.js", next).result[0];
  next = run("fn_split_leave_router.js", next).result[0];
  next = completeReconciliationProof(next);
  next = run("fn_split_leave_operation_viva_confirmed.js", next).result[0];
  assert.equal(next.payload[0]._id, inserted._id);
  assert.notEqual(next.payload[0]._id, prior._id);
  next.payload = { acknowledged: true, matchedCount: 1 };
  next = run("fn_split_leave_operation_viva_ack.js", next).result[0];
  next = run("fn_split_leave_daily_limit_find.js", next).result[1];
  next = run("fn_split_leave_daily_limit_route.js", next).result[1];
  next = run("fn_split_leave_game_update.js", next).result[0];
  const [query, update] = next.payload;
  assert.equal(query.updatedAt, game.updatedAt);
  assert.deepEqual(update.$set.participants.map((p: Msg) => p.id), ["client-2"]);
  assert.deepEqual(update.$set.metadata.splitPayment.payments, game.metadata.splitPayment.payments);
  assert.deepEqual(update.$set.metadata.leaveOperations[0], game.metadata.leaveOperations[0]);
  assert.deepEqual(prior, originalPrior);
  next.payload = { acknowledged: true, matchedCount: 1 };
  next = run("fn_split_leave_game_ack.js", next).result[0];
  next.payload = [{ ...game, ...update.$set }];
  next = run("fn_split_leave_generation_fence.js", next).result[0];
  next = run("fn_split_leave_operation_done.js", next).result[0];
  assert.equal(next.payload[1].$set.state, "DONE");
  next.payload = { acknowledged: true, matchedCount: 1 };
  const response = run("fn_split_leave_finalize.js", next).result[0];
  assert.equal(response.statusCode, 200);
  assert.equal(response.payload.state, "DONE");
  assert.equal(response.payload.message, "Вы вышли из игры");
});

test("same phantom snapshot has a stable recovery key, later projection gets a distinct key", () => {
  const first = completeReconciliationProof(reconciliationDiscovery())._splitLeaveCtx.operationId;
  assert.equal(completeReconciliationProof(reconciliationDiscovery())._splitLeaveCtx.operationId, first);
  const changed = phantomGame(); changed.updatedAt = "2026-08-01T09:01:00.000Z";
  assert.notEqual(completeReconciliationProof(reconciliationDiscovery(changed))._splitLeaveCtx.operationId, first);
});

for (const invalid of [
  { targetClientId: "other-client" }, { actorClientId: "other-client" }, { exerciseId: "other-exercise" },
  { gameId: "other-game" }, { mode: "ORGANIZER_TARGET" }, { state: "STARTED" },
  { vivaVerification: null }, { lkAppliedAt: null }, { bookingIds: [] }, { outcome: "REJOIN_PRESERVED" },
]) test(`recovery rejects unrelated or unconfirmed prior proof ${JSON.stringify(invalid)}`, () => {
  const msg = authorizeSelf(phantomGame()); msg.payload = [priorCancelledLeave(invalid)];
  const out = run("fn_split_leave_operation_route.js", msg).result;
  assert.equal(out[0], null);
  assert.equal(out[2].payload.state, "RETRY_REQUIRED");
});

test("ambiguous latest proof cannot trigger cleanup", () => {
  for (const rows of [[priorCancelledLeave(), priorCancelledLeave({ operationId: "other", _id: "game-1:other" })]]) {
    const msg = authorizeSelf(phantomGame()); msg.payload = rows;
    assert.equal(run("fn_split_leave_operation_route.js", msg).result[2].payload.state, "RETRY_REQUIRED");
  }
});

for (const payload of [
  {}, null, { content: [], last: false }, { content: [], totalElements: 2 },
  { content: [], number: 1 }, { content: [], hasNext: true },
  { content: [null] },
  { content: [{ id: "unknown-exercise" }] },
  { data: { items: [{ id: "new-booking", exerciseId: "exercise-1" }] } },
  { data: { data: [{ id: "new-booking", exerciseId: "exercise-1" }] } },
]) test(`recovery requires complete active absence ${JSON.stringify(payload)}`, () => {
  const msg = reconciliationDiscovery(); msg.statusCode = 200; msg.payload = payload;
  const out = run("fn_split_leave_router.js", msg).result;
  assert.equal(out[0], null); assert.equal(out[3], null); assert.equal(out[4], null);
  assert.equal(out[1].payload.state, "RETRY_REQUIRED");
});

function foregroundActiveBookingPayload(rows: Msg[]): Msg {
  return { content: rows, last: true, totalElements: rows.length };
}

test("foreground self leave with its own live Viva booking demotes reconciliation and cancels it normally", () => {
  const msg = reconciliationDiscovery();
  assert.equal(msg._splitLeaveCtx.foregroundRequest, true);
  assert.ok(msg._splitLeaveCtx.localReconciliation);
  msg.statusCode = 200;
  msg.payload = foregroundActiveBookingPayload([
    { id: "live-booking", exerciseId: "exercise-1", clientId: "client-1", isCancelled: false },
  ]);
  const out = run("fn_split_leave_router.js", msg).result;
  assert.equal(out[0], null); assert.equal(out[1], null);
  const next = out[4];
  assert.ok(next, "demoted reconciliation must start the durable normal leave operation");
  assert.equal(next._splitLeaveCtx.localReconciliation, undefined);
  assert.equal(next._splitLeaveCtx.reconciliationDemoted, true);
  assert.equal(next._splitLeaveCtx.vivaTargetMode, "BOOKINGS");
  assert.deepEqual(next._splitLeaveCtx.initialBookingIds, ["live-booking"]);
  assert.ok(next._splitLeaveCtx.membershipVersion);
  assert.notEqual(next._splitLeaveCtx.operationId, priorCancelledLeave().operationId);
  const started = run("fn_split_leave_operation_start.js", next).result[0];
  const inserted = started.payload[1].$setOnInsert;
  assert.equal(inserted.state, "STARTED");
  assert.equal(inserted.vivaTargetMode, "BOOKINGS");
  assert.equal(inserted.localReconciliation, undefined);
  assert.deepEqual(inserted.bookingIds, ["live-booking"]);
});

test("background recovery never demotes and still refuses an attributable live booking", () => {
  const msg = reconciliationDiscovery();
  delete msg._splitLeaveCtx.foregroundRequest;
  msg._splitLeaveCtx.backgroundStartedRecovery = true;
  msg.statusCode = 200;
  msg.payload = foregroundActiveBookingPayload([
    { id: "live-booking", clientId: "client-1", isCancelled: false },
  ]);
  const out = run("fn_split_leave_router.js", msg).result;
  assert.equal(out[0], null); assert.equal(out[3], null); assert.equal(out[4], null);
  assert.equal(out[1].statusCode, 202);
  assert.equal(out[1].payload.state, "RETRY_REQUIRED");
  assert.equal(out[1].payload.message, "В Viva есть действующая запись. Обновите игру перед новым выходом.");
});

test("foreground leave with an unattributable live booking still refuses", () => {
  const msg = reconciliationDiscovery();
  msg.statusCode = 200;
  msg.payload = foregroundActiveBookingPayload([{ id: "unlabelled-booking" }]);
  const out = run("fn_split_leave_router.js", msg).result;
  assert.equal(out[4], null);
  assert.equal(out[1].payload.state, "RETRY_REQUIRED");
  assert.equal(out[1].payload.message, "В Viva есть действующая запись. Обновите игру перед новым выходом.");
});

test("foreground leave with only unrelated live bookings keeps the local-only cleanup path", () => {
  const msg = reconciliationDiscovery();
  msg.statusCode = 200;
  msg.payload = foregroundActiveBookingPayload([
    { id: "other-booking", exerciseId: "other-exercise", clientId: "client-1", isCancelled: false },
  ]);
  const out = run("fn_split_leave_router.js", msg).result;
  const next = out[0];
  assert.ok(next, "guard must pass and continue to history verification");
  assert.equal(next.method, "GET");
  assert.equal(next._splitLeaveCtx.localReconciliation.priorOperationId, priorCancelledLeave().operationId);
  assert.equal(next._splitLeaveCtx.reconciliationDemoted, undefined);
});

for (const payload of [
  {}, { content: [] }, { content: [{ id: "old-booking", exerciseId: "exercise-1", isCancelled: false }] },
  { content: [{ id: "old-booking", exerciseId: "exercise-1", isCancelled: true }], last: false },
  { content: [{ id: "old-booking", exerciseId: "different-exercise", isCancelled: true }] },
]) test(`recovery needs exact complete cancelled history ${JSON.stringify(payload)}`, () => {
  let msg = reconciliationDiscovery(); msg.statusCode = 200; msg.payload = { content: [] };
  msg = run("fn_split_leave_router.js", msg).result[0];
  msg.statusCode = 200; msg.payload = payload;
  const out = run("fn_split_leave_router.js", msg).result;
  assert.equal(out[3], null); assert.equal(out[4], null);
  assert.equal(out[1].payload.state, "RETRY_REQUIRED");
});

test("reconciliation bypasses newer daily claims even if accidentally provided to route", () => {
  const msg = completeReconciliationProof(reconciliationDiscovery());
  msg.payload = [{ _id: "new-claim", state: "CONFIRMED", bookingId: "new-booking" }];
  const out = run("fn_split_leave_daily_limit_route.js", msg).result;
  assert.equal(out[0], null); assert.ok(out[1]);
  assert.equal(out[1]._splitLeaveCtx.dailyLimitReleaseOutcome, "NOT_APPLICABLE");
});

for (const state of ["STARTED", "VIVA_CONFIRMED"]) test(`background ${state} recovery rechecks Viva and keeps snapshot CAS`, () => {
  let msg = completeReconciliationProof(reconciliationDiscovery());
  msg = run("fn_split_leave_operation_start.js", msg).result[0];
  const operation = { ...msg.payload[1].$setOnInsert, state };
  const global = { vivacrm_access_token: "fixture-service-token" };
  msg = run("fn_split_leave_retry_select.js", { payload: [operation] }, { global }).result[0];
  msg.payload = [phantomGame()];
  msg = run("fn_split_leave_retry_hydrate.js", msg, { global }).result[1];
  assert.equal(msg._splitLeaveCtx.step, "start_verify_active");
  msg = run("fn_split_leave_router.js", msg).result[0];
  assert.equal(msg.method, "GET");
  msg = completeReconciliationProof(msg);
  msg = run("fn_split_leave_operation_viva_confirmed.js", msg).result[0];
  assert.equal(msg.payload[0].state, state);
  if (state === "VIVA_CONFIRMED") assert.ok(msg.payload[0].localApplyClaimToken);
});

test("background recovery preserves any changed snapshot and never releases a daily claim", () => {
  let msg = completeReconciliationProof(reconciliationDiscovery());
  msg = run("fn_split_leave_operation_start.js", msg).result[0];
  const operation = msg.payload[1].$setOnInsert;
  const global = { vivacrm_access_token: "fixture-service-token" };
  for (const change of ["updatedAt", "membershipId", "payment", "joinResponse"]) {
    const fresh = phantomGame();
    if (change === "updatedAt") fresh.updatedAt = "2026-08-01T10:00:00.000Z";
    if (change === "membershipId") fresh.participants[0].membershipId = "new-membership";
    if (change === "payment") fresh.metadata.splitPayment.payments = [{ clientId: "client-1", status: "PENDING" }];
    if (change === "joinResponse") fresh.metadata.joinResponses = { "79990000001": { status: "PENDING" } };
    msg = run("fn_split_leave_retry_select.js", { payload: [operation] }, { global }).result[0];
    msg.payload = [fresh];
    const out = run("fn_split_leave_retry_hydrate.js", msg, { global }).result;
    assert.equal(out[0], null); assert.equal(out[1], null); assert.equal(out[3], null);
    assert.equal(out[2].payload.reason, "local_reconciliation_snapshot_changed");
  }
});

test("recovery CAS conflict cannot report done and altered snapshot cannot generate update", () => {
  const msg = completeReconciliationProof(reconciliationDiscovery());
  msg.payload = { acknowledged: true, matchedCount: 0 };
  assert.equal(run("fn_split_leave_game_ack.js", msg).result[1].payload.state, "RETRY_REQUIRED");
  msg._splitLeaveCtx.game.updatedAt = "2026-08-01T10:00:00.000Z";
  assert.equal(run("fn_split_leave_game_update.js", msg).result[2].payload.state, "RETRY_REQUIRED");
});


test("first leave of imported Viva player without prior operation still discovers normal cancellation target", () => {
  let msg = authorizeSelf(phantomGame()); msg.payload = [];
  msg = run("fn_split_leave_operation_route.js", msg).result[0];
  assert.equal(msg._splitLeaveCtx.localReconciliation, undefined);
  msg = run("fn_split_leave_router.js", msg).result[0];
  msg.statusCode = 200;
  msg.payload = { content: [{ id: "first-booking", exerciseId: "exercise-1", clientId: "client-1" }] };
  msg = run("fn_split_leave_router.js", msg).result[4];
  assert.equal(msg._splitLeaveCtx.vivaTargetMode, "BOOKINGS");
  assert.deepEqual(msg._splitLeaveCtx.initialBookingIds, ["first-booking"]);
});

function routeSelfLeaveToNoLiveBooking(game: Msg): Msg {
  let msg = authorizeSelf(game);
  msg.payload = [];
  msg = run("fn_split_leave_operation_route.js", msg).result[0];
  assert.equal(msg._splitLeaveCtx.localReconciliation, undefined);
  msg = run("fn_split_leave_router.js", msg).result[0];
  assert.equal(msg.method, "GET");
  // No live booking at all for this exercise in the provider read.
  msg.statusCode = 200;
  msg.payload = { content: [], last: true, totalElements: 0 };
  msg = run("fn_split_leave_router.js", msg).result[0];
  assert.equal(msg.method, "GET");
  const result = run("fn_split_leave_router.js", msg).result;
  assert.equal(result[1], null, `expected a durable operation, got ${result[1]?.statusCode} ${result[1]?.payload?.message}`);
  const operation = result[4];
  assert.ok(operation);
  return operation;
}

test("self leave without any live Viva booking still starts a durable operation", () => {
  // Regression: a participant imported into the roster that the provider never
  // billed (no booking id, no payment, no prior operation) used to dead end on
  // "Не удалось зафиксировать поколение записи" and record nothing, so every
  // retry failed the same way and the player could never leave the game.
  const msg = routeSelfLeaveToNoLiveBooking(phantomGame());
  assert.equal(msg._splitLeaveCtx.vivaTargetMode, "NONE");
  assert.equal(msg._splitLeaveCtx.vivaVerification, "no_active_booking_for_exercise");
  assert.match(String(msg._splitLeaveCtx.membershipVersion || ""), /^[a-z0-9]+$/);

  const started = run("fn_split_leave_operation_start.js", msg).result[0];
  assert.ok(started && Array.isArray(started.payload));
  const inserted = started.payload[1].$setOnInsert;
  assert.equal(inserted.vivaTargetMode, "NONE");
  assert.deepEqual(inserted.bookingIds, []);
  assert.equal(inserted.membershipVersion, msg._splitLeaveCtx.membershipVersion);
  assert.equal(inserted._id, `${msg._splitLeaveCtx.gameId}:${msg._splitLeaveCtx.operationId}`);

  // A retry of the same snapshot must reuse one idempotent generation...
  assert.equal(routeSelfLeaveToNoLiveBooking(phantomGame())._splitLeaveCtx.operationId, msg._splitLeaveCtx.operationId);

  // ...while a changed roster snapshot (for example a rejoin) gets a new one.
  const rejoined = phantomGame();
  rejoined.updatedAt = "2026-08-02T10:00:00.000Z";
  assert.notEqual(routeSelfLeaveToNoLiveBooking(rejoined)._splitLeaveCtx.operationId, msg._splitLeaveCtx.operationId);
});


test("after phantom cleanup an absent player replays the durable DONE receipt without another provider mutation", () => {
  const game = phantomGame();
  game.participants = game.participants.filter((p: Msg) => p.id !== "client-1");
  const operation = priorCancelledLeave({ state: "DONE", vivaVerification: "no_active_booking_for_exercise", successMessage: "Вы вышли из игры" });
  game.metadata.leaveEvents = [{ playerId: "client-1", actor: "self", operationId: operation.operationId }];
  const msg = authorizeSelf(game);
  assert.equal(msg._splitLeaveCtx.step, "find_absent_self_leave");
  msg.payload = [operation];
  const out = run("fn_split_leave_operation_route.js", msg).result;
  assert.equal(out[0], null); assert.equal(out[1], null);
  const completed = finishReceiptAfterFenceRelease(out[4]);
  assert.equal(completed.statusCode, 200);
  assert.equal(completed.payload.state, "DONE");
  assert.equal(completed.payload.operationId, operation.operationId);
});

test("a client-editable leave marker cannot forge a successful exit receipt", () => {
  for (const proof of [[], [priorCancelledLeave({ targetClientId: "another-client" })]]) {
    const game = phantomGame(); game.participants = [];
    game.metadata.leaveEvents = [{ playerId: "client-1", actor: "self", operationId: priorCancelledLeave().operationId }];
    const msg = authorizeSelf(game); msg.payload = proof;
    const out = run("fn_split_leave_operation_route.js", msg).result;
    assert.equal(out[0], null); assert.equal(out[1], null);
    assert.equal(out[2].statusCode, 403);
  }
});


test("a leave marker alone cannot authorize writes through an active join response", () => {
  const game = phantomGame(); game.participants = [];
  game.metadata.leaveEvents = [{ playerId: "client-1", actor: "self", operationId: priorCancelledLeave().operationId }];
  game.metadata.joinResponses = { "79990000001": { status: "PENDING", membershipId: "unverified-marker-membership" } };
  const msg = prepareSelf(); msg.payload = [game];
  const out = run("fn_split_leave_authorize.js", msg).result;
  assert.equal(out[0], null);
  assert.equal(out[1].statusCode, 403);
  assert.ok(!out[3] && !out[4]);
});


test("return verification may leave a completed cancellation in VIVA_CONFIRMED; proof still recovers phantom", () => {
  const prior = priorCancelledLeave({ state: "VIVA_CONFIRMED" });
  const original = structuredClone(prior);
  const lookup = authorizeSelf(phantomGame());
  assert.ok(lookup.payload.state.$in.includes("VIVA_CONFIRMED"));
  const msg = completeReconciliationProof(reconciliationDiscovery(phantomGame(), prior));
  assert.equal(msg._splitLeaveCtx.vivaTargetMode, "NONE");
  assert.equal(msg._splitLeaveCtx.localReconciliation.priorOperationId, prior.operationId);
  assert.notEqual(msg._splitLeaveCtx.operationId, prior.operationId);
  assert.deepEqual(prior, original);
});

for (const invalid of [
  { lkAppliedAt: undefined }, { lkAppliedAt: null }, { outcome: undefined },
  { outcome: "REJOIN_PRESERVED" }, { vivaVerification: "unverified" },
]) test(`VIVA_CONFIRMED alone cannot prove completed local removal ${JSON.stringify(invalid)}`, () => {
  const msg = authorizeSelf(phantomGame());
  msg.payload = [priorCancelledLeave({ state: "VIVA_CONFIRMED", ...invalid })];
  const result = run("fn_split_leave_operation_route.js", msg).result;
  assert.equal(result[0], null); assert.equal(result[1], null);
  assert.equal(result[2].payload.state, "RETRY_REQUIRED");
});

test("re-added member uses the current roster booking and never inherits expired subscription evidence", () => {
  const game = selfGame();
  game.participants[0] = { ...game.participants[0], bookingId: "booking-new", membershipId: "viva-booking:booking-new" };
  game.metadata.splitPayment.payments[0].status = "EXPIRED";
  const msg = authorizeSelf(game);
  assert.deepEqual(msg._splitLeaveCtx.initialBookingIds, ["booking-new"]);
  assert.equal(msg._splitLeaveCtx.clientSubscriptionId, null);
  assert.notEqual(msg._splitLeaveCtx.operationId, authorizeSelf()._splitLeaveCtx.operationId);
});

test("fresh Viva check refuses a replaced or foreign booking before cancellation", () => {
  for (const row of [
    { id: "booking-new", exerciseId: "exercise-1", clientId: "client-1" },
    { id: "booking-1", exerciseId: "exercise-other", clientId: "client-1" },
    { id: "booking-1", exerciseId: "exercise-1", clientId: "client-other" },
  ]) {
    const msg = authorizeSelf();
    msg._splitLeaveCtx.step = "verify_active";
    msg._splitLeaveCtx.preCancelVerification = true;
    msg.statusCode = 200;
    msg.payload = { content: [row], last: true };
    const result = run("fn_split_leave_router.js", msg).result;
    assert.equal(result[0], null, "must issue no cancellation or probe");
    assert.equal(result[2].statusCode, 409);
  }
});

test("interrupted subscription return cannot claim verified return without durable baseline", () => {
  const msg = authorizeSelf();
  Object.assign(msg._splitLeaveCtx, { step: "verify_history", requestedRefundMethod: "SERVICE", subscriptionReturnChecks: [] });
  msg.statusCode = 200;
  msg.payload = { content: [{ id: "booking-1", exerciseId: "exercise-1", clientId: "client-1", cancelled: true }], last: true };
  const out = run("fn_split_leave_router.js", msg).result;
  assert.ok(out[3]);
  assert.equal(out[0], null, "must not repeat cancellation");
  assert.equal(out[3]._splitLeaveCtx.subscriptionReturnState, "RETURN_PENDING");
  assert.equal(out[3]._splitLeaveCtx.subscriptionReturnReason, "subscription_return_baseline_missing");
});

test("self leave preserves unrelated expired payment history", () => {
  const msg = authorizeSelf();
  const old = { clientId: "client-1", bookingId: "booking-old", status: "EXPIRED", cancelReason: "PAYMENT_TIMEOUT" };
  msg._splitLeaveCtx.game.metadata.splitPayment.payments.push(old);
  const update = run("fn_split_leave_game_update.js", msg).result[0].payload[1].$set;
  assert.deepEqual(update.metadata.splitPayment.payments.find((p: Msg) => p.bookingId === "booking-old"), old);
  assert.equal(update.metadata.splitPayment.payments.find((p: Msg) => p.bookingId === "booking-1").status, "LEFT");
});
