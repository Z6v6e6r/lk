import { createHash, randomUUID } from 'node:crypto';
import { gameCreateSlotId, readGameCreateSchedule } from './gameCreateScheduleRead.mjs';
import { readLevelGamePolicyContract } from './levelGameBookingSources.mjs';
import { createIsolatedLevelPublicWholeCourtPayment, createLevelPublicWholeCourtPreparation } from './levelPublicWholeCourtPreparation.mjs';

const tenantKey = 'iSkq6G';
const admissionPath = '/api/internal/game-eligibility/evaluate';
const maxAdmissionAge = 10_000;
const maxAdmissionBytes = 8192;
const { levelGamePolicyContract, levelGameD04Result } = readLevelGamePolicyContract();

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
    policyContract: levelGamePolicyContract,
    gameContext: { revision: draft.revision, organizerClientId: actor.providerClientId,
      anchor: null, individualRuleState: 'RESOLVED' },
  };
  const url = origin + admissionPath;
  const startedAt = now();
  const response = await fetchImpl(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    headers: { 'content-type': 'application/json', 'x-cup-game-eligibility-token': token },
    body: JSON.stringify(body),
  });
  const result = await readAdmissionBody(response, url);
  const verdict = levelGameD04Result(result, body, startedAt, now());
  if (!verdict || (!verdict.allow && verdict.code === 'SOURCE_UNAVAILABLE')) return null;
  return { ...scope(actor, draft), levelRestriction, decision: verdict.allow ? 'ALLOW' : 'DENY',
    mode: result.mode, policyRevision: result.policyRevision,
    anchor: verdict.anchor ? { schemaVersion: 1, ...verdict.anchor } : null,
    expiresAt: Date.parse(result.evaluatedAt) + maxAdmissionAge };
}

// The auth owner must verify the exact incoming Viva bearer against Viva's profile for
// the returned providerClientId and bind the result to the PadlHub actor and tenant.
// When the verified profile supplies a phone, the auth owner returns it normalized.
// The quote uses that same bearer. The CUP caller uses a separate integration credential.
function wholeCourtOwnerReaders({
  authenticateVivaBearer, readDraft, vivaFetch, cupFetch = fetch, cupOrigin, cupToken, now = Date.now,
}) {
  if (typeof authenticateVivaBearer !== 'function' || typeof readDraft !== 'function' || typeof vivaFetch !== 'function'
    || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(cupOrigin || '')
    || Number(cupOrigin.slice('http://127.0.0.1:'.length)) > 65535 || typeof cupToken !== 'string' || cupToken.length < 24) {
    throw new TypeError('whole-court preparation owners are unavailable');
  }
  return request => ({
    authenticate: authenticateVivaBearer, readDraft, now,
    readQuote: (actor, draft, signal) =>
      readLk1Quote(actor, draft, request.headers.get('authorization'), { fetchImpl: vivaFetch, now, signal }),
    readAdmission: (actor, draft, restriction, signal) =>
      readCupAdmission(actor, draft, restriction, { fetchImpl: cupFetch, token: cupToken, origin: cupOrigin, now, signal }),
  });
}

export function createLevelPublicWholeCourtOwnerPreparation(owners) {
  const readers = wholeCourtOwnerReaders(owners);
  return request => createLevelPublicWholeCourtPreparation(readers(request))(request);
}

export function createIsolatedLevelPublicWholeCourtOwnerPayment(owners, paymentOwner) {
  const readers = wholeCourtOwnerReaders(owners);
  return request => createIsolatedLevelPublicWholeCourtPayment(readers(request), paymentOwner)(request);
}
