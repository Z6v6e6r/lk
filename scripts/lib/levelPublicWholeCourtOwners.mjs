import { createHash, randomUUID } from 'node:crypto';
import { gameCreateSlotId, readGameCreateSchedule } from './gameCreateScheduleRead.mjs';
import { createLevelPublicWholeCourtPreparation } from './levelPublicWholeCourtPreparation.mjs';

const tenantKey = 'iSkq6G';
const admissionPath = '/api/internal/game-eligibility/evaluate';
const maxAdmissionAge = 10_000;
const maxAdmissionBytes = 8192;
const deniedCodes = ['OUT_OF_RANGE', 'LEVEL_UNKNOWN', 'LEVEL_IDENTITY_CONFLICT'];

const scope = (actor, draft) => ({
  tenantId: actor.tenantId, tenantKey: actor.tenantKey, actorId: actor.actorId,
  providerClientId: actor.providerClientId, draftId: draft.draftId,
  draftRevision: draft.revision, operationId: draft.operationId,
});

async function readAdmissionBody(response, url) {
  if (response.status !== 200 || response.url !== url || response.redirected
    || !response.headers.get('content-type')?.toLowerCase().startsWith('application/json')
    || !response.body) return null;
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      length += part.value.byteLength;
      if (length > maxAdmissionBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(part.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {
    reader.releaseLock();
  }
}

async function readLk1Quote(actor, draft, authorization, { fetchImpl, now, signal }) {
  const startsAt = Date.parse(draft.startsAt);
  const endsAt = Date.parse(draft.endsAt);
  if (actor.tenantKey !== tenantKey || draft.slotId !== gameCreateSlotId(draft.roomId, startsAt, endsAt)) return null;
  const quote = await readGameCreateSchedule({
    authorization, correlationId: draft.operationId, signal,
    query: { stationId: draft.stationId, slotId: draft.slotId,
      day: new Date(startsAt + 10_800_000).toISOString().slice(0, 10),
      durationMinutes: (endsAt - startsAt) / 60_000 },
  }, { fetchImpl, now, wholeCourtOnly: true });

  const expiresAt = Date.parse(quote.expiresAt);
  const observedAt = Date.parse(quote.observedAt);
  if (!Number.isFinite(observedAt) || observedAt > now() || expiresAt - observedAt !== 30_000) return null;
  const binding = scope(actor, draft);
  return {
    ...binding, slotId: draft.slotId, stationId: draft.stationId, roomId: draft.roomId,
    startsAt: draft.startsAt, endsAt: draft.endsAt, currency: quote.currency,
    amountMinor: quote.wholeCourtMinor, expiresAt,
    quoteId: createHash('sha256').update(JSON.stringify([binding, draft.stationId, draft.slotId, quote])).digest('hex'),
  };
}

async function readCupAdmission(actor, draft, levelRestriction, { fetchImpl, origin, token, now, signal }) {
  const phone = actor.providerPhone;
  if (phone !== undefined && (typeof phone !== 'string' || !/^\d{10,15}$/.test(phone))) return null;
  const body = {
    requestId: randomUUID(), activityId: draft.draftId, action: 'CREATE_GAME',
    tenantId: actor.tenantKey, clientId: actor.providerClientId, ...(phone ? { phone } : {}),
    minLevel: levelRestriction?.minLevel ?? null, maxLevel: levelRestriction?.maxLevel ?? null,
  };
  const url = origin + admissionPath;
  const response = await fetchImpl(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    headers: { 'content-type': 'application/json', 'x-cup-game-eligibility-token': token },
    body: JSON.stringify(body),
  });
  const result = await readAdmissionBody(response, url);
  const evaluatedAt = Date.parse(result?.evaluatedAt);
  const age = now() - evaluatedAt;
  if (result?.schemaVersion !== 1 || result.requestId !== body.requestId || result.activityId !== body.activityId
    || result.action !== body.action || result.tenantId !== body.tenantId || result.shadow !== false
    || result.enforced !== true || result.retryable !== false || !(age >= 0 && age < maxAdmissionAge)
    || (levelRestriction ? (result.rule?.minLevel !== body.minLevel || result.rule?.maxLevel !== body.maxLevel)
      : result.rule !== null)) return null;
  if (result.decision === 'ALLOW' && result.code !== (levelRestriction ? 'ELIGIBLE' : 'UNRESTRICTED')) return null;
  if (result.decision === 'DENY' && (!levelRestriction || !deniedCodes.includes(result.code))) return null;
  if (!['ALLOW', 'DENY'].includes(result.decision)) return null;
  return { ...scope(actor, draft), levelRestriction, decision: result.decision, expiresAt: evaluatedAt + maxAdmissionAge };
}

// The auth owner must verify the exact incoming Viva bearer against Viva's profile for
// the returned providerClientId and bind the result to the PadlHub actor and tenant.
// When the verified profile supplies a phone, the auth owner returns it normalized.
// The quote uses that same bearer. The CUP caller uses a separate integration credential.
export function createLevelPublicWholeCourtOwnerPreparation({
  authenticateVivaBearer, readDraft, vivaFetch, cupFetch = fetch, cupOrigin, cupToken, now = Date.now,
}) {
  if (typeof authenticateVivaBearer !== 'function' || typeof readDraft !== 'function' || typeof vivaFetch !== 'function'
    || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(cupOrigin || '')
    || Number(cupOrigin.slice('http://127.0.0.1:'.length)) > 65535 || typeof cupToken !== 'string' || cupToken.length < 24) {
    throw new TypeError('whole-court preparation owners are unavailable');
  }
  return request => createLevelPublicWholeCourtPreparation({
    authenticate: authenticateVivaBearer, readDraft, now,
    readQuote: (actor, draft, signal) =>
      readLk1Quote(actor, draft, request.headers.get('authorization'), { fetchImpl: vivaFetch, now, signal }),
    readAdmission: (actor, draft, restriction, signal) =>
      readCupAdmission(actor, draft, restriction, { fetchImpl: cupFetch, token: cupToken, origin: cupOrigin, now, signal }),
  })(request);
}
