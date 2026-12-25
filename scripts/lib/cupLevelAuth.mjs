import { validClientId } from './cupPlayerLevel.mjs';
import { createVivaFetch } from './vivaUserAgent.mjs';
const fail = code => { throw new Error(code); };
const CUP_LEVEL_PROFILE_URL = 'https://api.vivacrm.ru/end-user/api/v1/iSkq6G/profile';

/** Verify a caller's Bearer token against the Viva CRM profile with the project User-Agent contract. */
export function createCupLevelBearerVerifier(fetchImplementation = globalThis.fetch) {
  const vivaFetch = createVivaFetch(fetchImplementation);
  return async authorization => {
    const response = await vivaFetch(CUP_LEVEL_PROFILE_URL, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { Authorization: authorization, Accept: 'application/json' },
    });
    if ([401, 403].includes(response.status)) fail('LEVEL_AUTH_REQUIRED');
    if (response.status !== 200) fail('LEVEL_UNAVAILABLE');
    return (await response.json())?.id;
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
