// Called synchronously by the dedicated HTTP-in node. No actor, booking or login scope.
const fail = (statusCode) => [null, {
  req: msg.req, res: msg.res, statusCode,
  headers: { 'cache-control': 'no-store', 'content-type': 'application/json' },
  payload: { code: 'RECOVERY_CHECK_REJECTED' },
}];
const exact = (obj, fields) => obj && typeof obj === 'object' && !Array.isArray(obj)
  && Object.keys(obj).sort().join(',') === fields.sort().join(',');
const uuid = (x) => typeof x === 'string'
  && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(x);
const path = '/lk/integrations/v1/viva-profile-recovery-checks';
const body = msg.payload;
const req = msg.req;
const headers = req?.headers;
const authorization = headers?.authorization;
if (headers) delete headers.authorization;
if (Array.isArray(req?.rawHeaders)) {
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if (String(req.rawHeaders[i]).toLowerCase() === 'authorization') req.rawHeaders[i + 1] = '';
  }
}
if (req) delete req.body;
delete msg.payload;
try {
  if (req.method !== 'POST' || (req.originalUrl || req.url) !== path
    || Object.keys(req.query || {}).length || headers['content-type'] !== 'application/json'
    || typeof authorization !== 'string' || authorization.length > 4096
    || !/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(authorization)) return fail(401);
  const get = (field) => env.get('LK2_BOOKED_OPERATION_DELEGATION_' + field);
  const issuer = get('ISSUER'), audience = get('AUDIENCE'), kid = get('KEY_ID');
  const pem = get('PUBLIC_KEY_PEM')?.replace(/\\n/g, '\n');
  if (![issuer, audience, kid, pem].every((x) => typeof x === 'string' && x.length)
    || !pem.startsWith('-----BEGIN PUBLIC KEY-----')) return fail(503);
  const [head, claims, signature] = authorization.slice(7).split('.');
  const key = nodeCrypto.createPublicKey(pem);
  if (key.asymmetricKeyType !== 'rsa' || !(key.asymmetricKeyDetails?.modulusLength >= 2048)) return fail(503);
  const bytes = Buffer.from(signature, 'base64url');
  if (bytes.toString('base64url') !== signature
    || !nodeCrypto.verify('RSA-SHA256', Buffer.from(head + '.' + claims), key, bytes)) return fail(401);
  const parse = (value) => {
    const obj = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (Buffer.from(JSON.stringify(obj)).toString('base64url') !== value) throw Error();
    return obj;
  };
  const h = parse(head), c = parse(claims), now = Math.floor(Date.now() / 1000);
  if (!exact(h, ['alg','typ','kid']) || h.alg !== 'RS256' || h.kid !== kid || h.typ !== 'phub-viva-profile-recovery+jwt'
    || !exact(c, ['contract_version','scope','method','path','tenant_key','provider_tenant','correlation_id',
      'request_sha256','iss','aud','sub','iat','nbf','exp','jti'])
    || c.iss !== issuer || c.aud !== audience || c.sub !== 'lk2-api'
    || c.scope !== 'viva.profile.recovery.check' || c.contract_version !== 1
    || c.method !== 'POST' || c.path !== path || c.tenant_key !== 'local-padel' || c.provider_tenant !== 'iSkq6G'
    || !uuid(c.jti) || !uuid(c.correlation_id) || headers['x-correlation-id'] !== c.correlation_id
    || ![c.iat,c.nbf,c.exp].every(Number.isSafeInteger) || c.nbf !== c.iat || c.iat > now || c.exp <= now
    || c.exp <= c.iat || c.exp - c.iat > 30) return fail(401);
  if (!exact(body, ['contractVersion','operationId','phoneE164','providerClientId'])
    || body.contractVersion !== 1 || body.operationId !== c.jti || typeof body.phoneE164 !== 'string'
    || !/^\+7\d{10}$/.test(body.phoneE164) || !uuid(body.providerClientId)
    || c.request_sha256 !== nodeCrypto.createHash('sha256').update(JSON.stringify(body)).digest('hex')) return fail(403);
  // One LK1 receiver, one issuer slot per minute across LK2 replicas. No PII in context.
  if ((context.get('nextRead') || 0) > now) return fail(429);
  context.set('nextRead', now + 31);
  const pipeline = recoveryPipeline(body.phoneE164);
  return [{
    req, res: msg.res, operationId: c.jti, validUntil: c.exp, proof: body,
    payload: [pipeline, { maxTimeMS: 1500, allowDiskUse: false,
      readPreference: 'primary', readConcern: { level: 'majority' } }],
  }, null];
} catch { return fail(401); }
