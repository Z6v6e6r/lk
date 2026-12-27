import fs from 'node:fs';
import crypto from 'node:crypto';
import { createLk1VivaServiceToken } from './lk1VivaServiceToken.mjs';
import { createVivaFetch } from './vivaUserAgent.mjs';

const fail = (code, playerId) => { const error = Error(code); error.playerId = playerId; throw error; };
// The provider proves only that the exact roster identity exists. Ignore all profile values.
export function parseFprVivaIdentity(profile, clientId, fetchedAt = new Date().toISOString()) {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile) || profile.id !== clientId
    || !Number.isFinite(Date.parse(fetchedAt))) fail('FPR_START_VIVA_UNAVAILABLE', clientId);
  return Object.freeze({ clientId, fetchedAt,
    evidenceSha256: crypto.createHash('sha256').update(JSON.stringify({ clientId, fetchedAt })).digest('hex') });
}

/** Existing root-only attendance configuration; no credential changes or browser input. */
export function readFprVivaServiceConfig() {
  const file = '/etc/padlhub-rating-worker.env';
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.uid !== 0 || (stat.mode & 0o077) || stat.nlink !== 1) throw Error('FPR_START_VIVA_UNAVAILABLE');
    const values = Object.fromEntries(fs.readFileSync(fd, 'utf8').split('\n').flatMap(line => {
      const text = line.trim(); if (!text || text.startsWith('#')) return [];
      const at = text.indexOf('='); if (at <= 0) return [];
      let value = text.slice(at + 1).trim();
      if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
      return [[text.slice(0, at), value]];
    }));
    return { tokenUrl: 'https://kc.vivacrm.ru/realms/prod/protocol/openid-connect/token',
      clientId: values.VIVA_CLIENT_ID, username: values.VIVA_USERNAME, password: values.VIVA_PASSWORD };
  } finally { fs.closeSync(fd); }
}

export function createFprIdentityReader({ readConfig = readFprVivaServiceConfig, fetchImpl = fetch,
  now = () => new Date().toISOString(), budgetMs = 9000 } = {}) {
  if (!Number.isInteger(budgetMs) || budgetMs < 1000 || budgetMs > 10000) throw Error('FPR_START_ARGUMENTS');
  return async clientIds => {
    const deadline = AbortSignal.timeout(budgetMs);
    const vivaFetch = createVivaFetch((url, options) => fetchImpl(url, { ...options,
      signal: AbortSignal.any([deadline, options.signal].filter(Boolean)) }));
    const token = createLk1VivaServiceToken({ readConfig, fetchImpl: vivaFetch, timeoutMs: budgetMs });
    let bearer;
    try { bearer = await token(); } catch { fail('FPR_START_VIVA_UNAVAILABLE', clientIds[0]); }
    const results = new Map(); let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(6, clientIds.length) }, async () => {
      while (cursor < clientIds.length) {
        const clientId = clientIds[cursor++];
        try {
          const response = await vivaFetch('https://api.vivacrm.ru/api/v1/clients/' + encodeURIComponent(clientId),
            { method: 'GET', redirect: 'error', signal: deadline,
              headers: { Authorization: 'Bearer ' + bearer, Accept: 'application/json' } });
          if (response.status !== 200) fail('FPR_START_VIVA_UNAVAILABLE', clientId);
          const parsed = parseFprVivaIdentity(await response.json(), clientId, now());
          results.set(clientId, parsed);
        } catch (error) {
          if (/^FPR_START_(INVALID_LEVEL|VIVA_UNAVAILABLE)$/.test(error.message)) throw error;
          fail('FPR_START_VIVA_UNAVAILABLE', clientId);
        }
      }
    }));
    return results;
  };
}
