// The same RS256 issuer signs the accepted amount and exact physical target.
// No payment, session or return URL is taken from the browser.
const verified = trVerify(msg, env, 'managed');
bookedOperationScrubDelegation(msg);
const deny = (statusCode, code) => [null, { req: msg.req, res: msg.res, statusCode,
  headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' }, payload: { code } }];
if (!verified.ok) return deny(verified.statusCode, verified.code);
const { claims: c, actorToken, request } = verified;
if (c.exp * 1000 <= Date.now()) return deny(401, 'TRAINING_DELEGATION_EXPIRED');
msg._levelManaged = {
  binding: trBinding(c), operationId: c.operation_id, tenantKey: c.tenant_key,
  actorClientId: c.provider_client_id, clientSubscriptionId: c.provider_client_subscription_id,
  exerciseId: request.exerciseId, subscriptionProductId: request.subscriptionProductId,
  stationId: request.stationId, directionId: request.directionId, typeId: request.typeId,
  date: c.date_hint, visits: request.visits, quote: request.quote, originalOnly: c.recovery_only === true,
  until: Math.min(c.exp * 1000, Date.parse(c.actor_token_expires_at)),
};
msg.req.headers.authorization = 'Bearer ' + actorToken;
msg.req.headers['idempotency-key'] = c.operation_id;
msg.payload = { operationId: c.operation_id, exerciseId: request.exerciseId,
  clientSubscriptionId: c.provider_client_subscription_id, expectedGroupDiscount: request.quote };
return [msg, null];
