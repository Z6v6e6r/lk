// CL-03 transport signals. Never interpret browser or HTTP observations as a business decision.
const routes = new Map([
  ["/lk/subscriptions/game-price-preview", "QUOTE"],
  ["/lk/subscription-bookings", "BOOKING"],
  ["/lk/subscription-bookings/:operationId", "BOOKING"],
  ["/lk/games/:gameId/join", "BOOKING"],
  ["/lk/games/:gameId/split/join", "BOOKING"],
  ["/lk/games/:gameId/split/leave", "BOOKING"],
  ["/lk/games/payment/confirm", "PAYMENT"],
]);
const id = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const uuid = value => typeof value === "string" && id.test(value);

export function customerStep(input) {
  if (!input || !routes.has(input.route) || !uuid(input.operationId) || !uuid(input.requestId) ||
      !["LK1", "WIDGET"].includes(input.channel) ||
      !["STARTED", "RESPONSE", "TECHNICAL", "OUTCOME_UNKNOWN"].includes(input.step) ||
      !Number.isInteger(input.attempt) || input.attempt < 1 || input.attempt > 99) return null;
  return { schemaVersion: 1, channel: input.channel, operationId: input.operationId, requestId: input.requestId,
    attempt: input.attempt, route: input.route, objectType: routes.get(input.route), step: input.step,
    serverRequestId: input.step !== "STARTED" && uuid(input.serverRequestId) ? input.serverRequestId : null };
}

export function serverStep(event) {
  if (!event || !routes.has(event.routeTemplate) || !uuid(event.requestId) || !uuid(event.diagnosticEventId)) return null;
  const step = event.eventKind === "request_terminal"
    ? event.code === "DISCONNECT" ? "OUTCOME_UNKNOWN" : event.httpStatus >= 500 ? "TECHNICAL" : "RESPONSE"
    : event.stage === "ingress" && event.eventKind === "stage" ? "STARTED" : null;
  return step && { schemaVersion: 1, source: "NODE_RED", requestId: event.requestId, sourceEventId: event.diagnosticEventId,
    objectType: routes.get(event.routeTemplate), step };
}
