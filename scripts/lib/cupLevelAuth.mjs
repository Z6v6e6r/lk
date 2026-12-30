import { validClientId } from './cupPlayerLevel.mjs';
const fail = code => { throw new Error(code); };
const CUP_IDENTITY_VERIFY_PATH = '/internal/lk/identity/verify';

/** Verify a caller's Bearer token through CUP's signed Keycloak identity verifier (no Viva profile call). */
export function createCupLevelBearerVerifier({
  apiBase,
  integrationToken,
  fetchImplementation = globalThis.fetch,
} = {}) {
  const base = typeof apiBase === 'string' ? apiBase.trim().replace(/\/+$/, '') : '';
  const token = typeof integrationToken === 'string' ? integrationToken.trim() : '';
  if (!base || !token) fail('LEVEL_UNAVAILABLE');
  return async authorization => {
    const response = await fetchImplementation(base + CUP_IDENTITY_VERIFY_PATH, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { Authorization: authorization, 'X-CUP-Integration-Token': token, Accept: 'application/json' },
    });
    if (response.status === 401) fail('LEVEL_AUTH_REQUIRED');
    if (response.status !== 200) fail('LEVEL_UNAVAILABLE');
    const result = await response.json().catch(() => null);
    const actor = result?.ok === true && result.actor?.verified === true
      && result.actor?.source === 'cup-keycloak-jwt' ? result.actor : null;
    if (!actor) fail('LEVEL_UNAVAILABLE');
    const actorId = validClientId(actor.clientId) ? actor.clientId : actor.subject;
    if (!validClientId(actorId)) fail('LEVEL_AUTH_REQUIRED');
    return actorId;
  };
}

/** Private child input: actor comes from a verified route or exact Bearer verification. */
export async function authorizeCupLevelInput(raw, verifyBearer) {
  if (!raw || !validClientId(raw.actorId) || !['read', 'initialize', 'verify'].includes(raw.operation)) fail('LEVEL_ARGUMENTS');
  const { authorization, _verified: ignored, ...input } = raw;
  void ignored;
  if (authorization !== undefined) {
    if (typeof authorization !== 'string' || !/^Bearer\s+\S+$/i.test(authorization)) fail('LEVEL_AUTH_REQUIRED');
    const actorId = await verifyBearer(authorization);
    if (!validClientId(actorId)) fail('LEVEL_AUTH_REQUIRED');
    input.actorId = actorId;
  } else if (input.operation === 'verify') fail('LEVEL_AUTH_REQUIRED');
  if (input.operation === 'initialize' && input.clientId !== input.actorId) fail('LEVEL_FORBIDDEN');
  return input;
}
