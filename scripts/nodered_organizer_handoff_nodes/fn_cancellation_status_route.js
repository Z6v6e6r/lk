const s = msg._gameCancellationStatus;
const tokenUrl = 'https://kc.vivacrm.ru/realms/prod/protocol/openid-connect/token';
const ownerKey = 'vivacrm_token_refresh_owner';
const lockKey = 'vivacrm_token_refresh_lock_until';
const clean = () => {
  for (const key of ['payload', 'headers', 'url', 'method', 'responseUrl', 'responseCookies',
    'cookies', 'redirectList', 'statusCode', 'error']) delete msg[key];
};
const reply = (status, payload) => {
  clean();
  msg.statusCode = status;
  msg.payload = payload;
  msg.headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' };
  delete msg._gameCancellationStatus;
  return [null, null, msg, null];
};
const unavailable = code => reply(503, { ok: false, state: 'UNVERIFIED', gameId: s?.gameId, code });
const expiresAt = token => {
  try {
    if (typeof token !== 'string' || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return 0;
    const exp = JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString('utf8')).exp;
    return Number.isSafeInteger(exp) ? exp * 1000 : 0;
  } catch { return 0; }
};
const read = (path, token) => {
  clean();
  msg.method = 'GET';
  s.expectedUrl = msg.url = 'https://api.vivacrm.ru' + path;
  msg.headers = { Authorization: 'Bearer ' + token, Accept: 'application/json' };
  msg.followRedirects = false;
  msg.requestTimeout = 10000;
  return [msg, null, null, null];
};
if (!s) return unavailable('CANCELLATION_CONTEXT_MISSING');
// Resume the exact authorized read. An OAuth reply is never booking evidence.
if (s.refresh) {
  const { owner, path } = s.refresh;
  delete s.refresh;
  if (!owner || global.get(ownerKey) !== owner) return unavailable('VIVA_SERVICE_TOKEN_REFRESH_SUPERSEDED');
  const current = global.get(lockKey) > Date.now();
  global.set(ownerKey, null);
  global.set(lockKey, 0);
  const token = msg.payload?.access_token;
  const ttl = msg.payload?.expires_in;
  const until = Math.min(expiresAt(token), Date.now() + Number(ttl) * 1000);
  if (!current || msg.error || msg.statusCode !== 200 || msg.method !== 'POST'
    || msg.url !== tokenUrl || msg.responseUrl !== tokenUrl || msg.redirectList?.length
    || !Number.isFinite(ttl) || !(until > Date.now() + 60000)) {
    return unavailable('VIVA_SERVICE_AUTH_UNAVAILABLE');
  }
  global.set('vivacrm_access_token', token);
  global.set('vivacrm_token_expires_at', until);
  return read(path, token);
}
const expected = s.expectedUrl;
const invalid = expected && (msg.method !== 'GET' || msg.url !== expected || msg.responseUrl !== expected
  || msg.statusCode !== 200 || msg.redirectList?.length);
delete s.expectedUrl;
const effect = gameCancellationStep(s, { payload: msg.payload, status: expected ? msg.statusCode : undefined,
  error: !!msg.error || !!invalid });
if (effect.kind === 'reply') return reply(effect.status, effect.payload);
if (effect.kind === 'find') { clean(); msg.payload = effect.query; return [null, null, null, msg]; }
if (effect.kind === 'update') { clean(); msg.payload = [effect.query, effect.change, effect.options]; return [null, msg, null, null]; }
if (effect.kind !== 'http' || effect.method !== 'GET') return unavailable('CANCELLATION_EFFECT_INVALID');

// Only reached after the membership and booking binding checks. Share the
// refresh lock with LK Games and keep the original reconciliation deadline.
const token = global.get('vivacrm_access_token');
const now = Date.now();
const cachedExpiry = global.get('vivacrm_token_expires_at');
if (Math.min(expiresAt(token), cachedExpiry ?? Infinity) > now + 60000) return read(effect.path, token);
if (global.get(lockKey) > now) return unavailable('VIVA_SERVICE_TOKEN_REFRESH_IN_PROGRESS');
const username = env.get('VIVA_SERVICE_USERNAME');
const password = env.get('VIVA_SERVICE_PASSWORD');
const clientId = env.get('VIVA_SERVICE_CLIENT_ID');
if (!username || !password || !clientId || env.get('VIVA_SERVICE_TOKEN_URL') !== tokenUrl) {
  return unavailable('VIVA_SERVICE_AUTH_NOT_CONFIGURED');
}
const owner = 'cancellation:' + now + ':' + msg._msgid;
global.set(ownerKey, owner);
global.set(lockKey, now + 10000);
s.refresh = { owner, path: effect.path };
clean();
msg.method = 'POST';
msg.url = tokenUrl;
msg.followRedirects = false;
msg.requestTimeout = 8000;
msg.headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
msg.payload = Object.entries({ grant_type: 'password', client_id: clientId, username, password })
  .map(([key, value]) => key + '=' + encodeURIComponent(value)).join('&');
return [msg, null, null, null];
