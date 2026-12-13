import { composeResidencyGroupQuoteArtifacts } from "./patch_nodered_residency_group_quote.mjs";
import { buildExactGraphContract, validateReviewedFlowContract } from "./nodered_reviewed_flow_deploy/runtime_contract.mjs";

const BOOKING = "lk_subscription_booking_";
const QUOTE = "lk_subscription_price_preview_20260908_";
const STORE_ID = "lk_residency_lifecycle_store_20261118";

export const GROUP_BOOKING_ROUTER_ID = BOOKING + "router_20260804";

export function addGroupExistingBookingCheck(source) {
  const anchor = "    ctx.lk1.cancellationSnapshot = { observedAt: ctx.bookingsObservedAt,";
  if (source.split(anchor).length !== 2 || source.includes("RESIDENCY_GROUP_ALREADY_BOOKED")) {
    throw new Error("GROUP booking history check preimage changed");
  }
  const candidate = source.replace(anchor, `    if (msg._residencyGroupCheckout && ctx.managedAction === "BOOK_GROUP_TRAINING") {
      const currentGroupBookings = [...extractItems(activeBookingsPayload), ...bookings]
        .filter(booking => !isExplicitlyCancelledBooking(booking));
      const bookedExerciseIds = currentGroupBookings.map(booking => normalizeId(bookingExerciseId(booking)));
      if (bookedExerciseIds.includes(normalizeId(ctx.exerciseId))) {
        return finishError(ctx, 409, "Вы уже записаны на эту тренировку", { code: "RESIDENCY_GROUP_ALREADY_BOOKED" });
      }
      if (bookedExerciseIds.some(id => !id)) {
        return finishPending(ctx, "Не удалось определить занятие в существующей записи Viva");
      }
    }
${anchor}`);
  new Function("msg", "global", "node", "env", candidate);
  return candidate;
}

export function composeResidencyGroupCheckoutArtifacts(sourceBytes) {
  const quote = composeResidencyGroupQuoteArtifacts(sourceBytes);
  const flow = JSON.parse(quote.candidateBytes);
  const find = id => flow.find(node => node.id === id);
  const booking = name => find(BOOKING + name + "_20260804");
  const post = booking("post"), prepare = booking("prepare"), router = booking("router");
  const fpr = find("lk_residency_fpr_v5_gateway_20261205");
  const http = booking("http"), finalize = booking("finalize"), response = booking("response");
  const quotePrepare = find(QUOTE + "group_quote_prepare"), quoteFinish = find(QUOTE + "group_quote_finish");
  const exactWire = (node, output, target) => JSON.stringify(node?.wires?.[output]) === JSON.stringify([target?.id]);
  if (post?.type !== "http in" || post.method !== "post" || post.url !== "/lk/subscription-bookings"
    || !prepare || !router || !http || !finalize || !response || !quotePrepare || !quoteFinish
    || fpr?.type !== "function" || fpr.d || fpr.z !== post.z
    || !exactWire(post, 0, fpr) || !exactWire(fpr, 0, prepare) || !exactWire(router, 0, http) || !exactWire(router, 4, finalize)
    || [prepare, router, http, finalize, response, quotePrepare, quoteFinish].some(node => node.d || node.z !== post.z)) {
    throw new Error("GROUP checkout requires the reviewed subscription booking graph");
  }
  const stage = name => "lk_residency_group_checkout_" + name;
  const routes = {
    entry: [[prepare.id], [response.id], [quotePrepare.id]],
    claim: [[prepare.id], [response.id], []],
    dispatch: [[http.id], [response.id], [router.id]],
    finish: [[finalize.id], [response.id], []],
  };
  const nodes = Object.entries(routes).map(([name, wires], index) => {
    if (find(stage(name))) throw new Error("GROUP checkout node already present");
    return { id: stage(name), type: "padlhub-residency-group-checkout", z: post.z,
      name: "GROUP C06 " + name, store: STORE_ID, stage: name, x: 540 + index * 190, y: 1200, wires };
  });
  // FPR keeps first refusal. Only its native pass-through enters GROUP.
  fpr.wires[0] = [stage("entry")];
  router.func = addGroupExistingBookingCheck(router.func);
  router.wires[0] = [stage("dispatch")];
  router.wires[4] = [stage("finish")];
  quoteFinish.wires[2] = [stage("claim")];
  const candidateBytes = Buffer.from(JSON.stringify(flow.concat(nodes), null, 2) + "\n");
  const contract = buildExactGraphContract({
    liveBytes: sourceBytes, candidateBytes, deploymentId: "residency-group-checkout",
    allowedChanges: [
      { id: QUOTE + "post", fields: ["wires"] },
      { id: QUOTE + "router", fields: ["func", "wires"] },
      { id: QUOTE + "error", fields: ["wires"] },
      { id: fpr.id, fields: ["wires"] },
      { id: router.id, fields: ["func", "wires"] },
    ],
    allowedAdditionIds: [quotePrepare.id, quoteFinish.id, ...nodes.map(node => node.id)],
  });
  validateReviewedFlowContract({ liveBytes: sourceBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}
