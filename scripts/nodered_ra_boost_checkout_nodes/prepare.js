// Request admission for the separate RA Boost commercial checkout.
const fail = (status, code) => [null, raBoostReply(msg, status, { code })];
if (!raBoostEnabled()) return fail(503, 'RA_BOOST_CHECKOUT_UNAVAILABLE');
const request = msg.req;
if (!raBoostObj(request) || !raBoostObj(request.query || {}) || Object.keys(request.query || {}).length
  || request.method !== 'POST' || !/^application\/json(?:;\s*charset=utf-8)?$/i.test(request.headers?.['content-type'] || ''))
  return fail(400, 'RA_BOOST_REQUEST_INVALID');
const authorization = typeof request.headers?.authorization === 'string' ? request.headers.authorization.trim() : '';
if (!raBoostBearer.test(authorization)) return fail(401, 'RA_BOOST_AUTH_REQUIRED');
const body = raBoostRequest(msg.payload);
if (!body) return fail(400, 'RA_BOOST_REQUEST_INVALID');
const path = String(request.originalUrl || request.url || '').split('?')[0];
const expectedAction = path === raBoostPrefix + '/purchase' ? 'PURCHASE'
  : path === raBoostPrefix + '/status' ? 'STATUS' : null;
if (!expectedAction || body.action !== expectedAction) return fail(400, 'RA_BOOST_REQUEST_INVALID');
const idempotencyKey = body.action === 'PURCHASE'
  ? (typeof request.headers?.['idempotency-key'] === 'string' ? request.headers['idempotency-key'].trim() : '')
  : null;
if (body.action === 'PURCHASE' && !raBoostKey.test(idempotencyKey))
  return fail(400, 'RA_BOOST_IDEMPOTENCY_KEY_REQUIRED');
if (body.action === 'PURCHASE' && !raBoostConfig()) return fail(503, 'RA_BOOST_CHECKOUT_UNAVAILABLE');
msg._raBoost = {
  phase: 'start',
  action: body.action,
  body,
  actorToken: authorization,
  idempotencyKey,
  correlationId: raBoostText(request.headers?.['x-correlation-id'], 128) || nodeCrypto.randomUUID(),
};
msg.payload = undefined;
return [msg, null];
