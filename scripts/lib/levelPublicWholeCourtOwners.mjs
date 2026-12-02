import { createHash, randomUUID } from 'node:crypto';
import { GameCreateScheduleReadError, gameCreateSlotId, readGameCreateSchedule } from './gameCreateScheduleRead.mjs';
import { readLevelGamePolicyContract } from './levelGameBookingSources.mjs';
import { createIsolatedLevelPublicWholeCourtDraft, createIsolatedLevelPublicWholeCourtPayment,
  createLevelPublicWholeCourtPreparation, LEVEL_PUBLIC_WHOLE_COURT_DRAFT, LEVEL_PUBLIC_WHOLE_COURT_PAY,
  LEVEL_PUBLIC_WHOLE_COURT_PREPARE } from './levelPublicWholeCourtPreparation.mjs';
import { createVivaFetch } from './vivaUserAgent.mjs';

const tenantKey = 'iSkq6G';
const profileUrl = 'https://api.vivacrm.ru/end-user/api/v1/' + tenantKey + '/profile';
const admissionPath = '/api/internal/game-eligibility/evaluate';
const maxAdmissionAge = 10_000;
const maxResponseBytes = 8192;
const { levelGamePolicyContract, levelGameD04Result } = readLevelGamePolicyContract();

const scope = (actor, draft) => ({
  tenantId: actor.tenantId, tenantKey: actor.tenantKey, actorId: actor.actorId,
  providerClientId: actor.providerClientId, draftId: draft.draftId,
  draftRevision: draft.revision, operationId: draft.operationId,
});

async function readBoundJson(response, url) {
  if (response.status !== 200 || response.url !== url || response.redirected
    || !response.headers.get('content-type')?.toLowerCase().startsWith('application/json')
    || !response.body) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      length += part.value.byteLength;
      if (length > maxResponseBytes) {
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

async function readWholeCourtPrice(query, authorization, correlationId, { fetchImpl, now, signal }) {
  const quote = await readGameCreateSchedule({ authorization, correlationId, signal, query },
    { fetchImpl, now, wholeCourtOnly: true });
  const expiresAt = Date.parse(quote.expiresAt);
  const observedAt = Date.parse(quote.observedAt);
  return Number.isFinite(observedAt) && observedAt <= now() && expiresAt - observedAt === 30_000
    ? { quote, expiresAt } : null;
}

async function readLk1Quote(actor, draft, authorization, { fetchImpl, now, signal }) {
  const startsAt = Date.parse(draft.startsAt);
  const endsAt = Date.parse(draft.endsAt);
  if (actor.tenantKey !== tenantKey || draft.slotId !== gameCreateSlotId(draft.roomId, startsAt, endsAt)) return null;
  const result = await readWholeCourtPrice({ stationId: draft.stationId, slotId: draft.slotId,
    day: new Date(startsAt + 10_800_000).toISOString().slice(0, 10),
    durationMinutes: (endsAt - startsAt) / 60_000 }, authorization, draft.operationId, { fetchImpl, now, signal });
  if (!result) return null;
  const { quote, expiresAt } = result;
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
  const result = await readBoundJson(response, url);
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
  requireDraftRevision = false,
}) {
  if (typeof authenticateVivaBearer !== 'function' || typeof readDraft !== 'function' || typeof vivaFetch !== 'function'
    || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(cupOrigin || '')
    || Number(cupOrigin.slice('http://127.0.0.1:'.length)) > 65535 || typeof cupToken !== 'string' || cupToken.length < 24) {
    throw new TypeError('whole-court preparation owners are unavailable');
  }
  return request => ({
    authenticate: authenticateVivaBearer, readDraft, now, requireDraftRevision,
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

async function readServerActor(authorization, signal, vivaFetch, lookupActor) {
  const response = await vivaFetch(profileUrl, {
    method: 'GET', redirect: 'error', cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    headers: { accept: 'application/json', authorization },
  });
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel();
    return null;
  }
  const body = await readBoundJson(response, profileUrl);
  if (!body) throw new Error('whole-court Viva profile unavailable');
  const aliases = [body.id, body.clientId, body.data?.id, body.data?.clientId].filter(value => value != null);
  const [providerClientId] = aliases;
  if (typeof providerClientId !== 'string' || !/^[A-Za-z0-9._:-]{1,160}$/.test(providerClientId)
    || !aliases.every(value => value === providerClientId)) return null;
  const actor = await lookupActor(tenantKey, providerClientId, signal);
  if (actor?.tenantKey !== tenantKey || actor.providerClientId !== providerClientId) return null;
  const phone = body.data?.phone ?? body.phone;
  return { tenantId: actor.tenantId, tenantKey, actorId: actor.actorId, providerClientId,
    ...(typeof phone === 'string' && /^\d{10,15}$/.test(phone) ? { providerPhone: phone } : {}) };
}

async function readDraftSelection(actor, command, authorization, { fetchImpl, now, signal }) {
  if (actor.tenantKey !== tenantKey) return null;
  const { stationId, day, durationMinutes, slotId } = command;
  const query = { stationId, day, durationMinutes };
  const correlationId = randomUUID();
  try {
    const { slots } = await readGameCreateSchedule({ authorization, correlationId, signal, query },
      { fetchImpl, now, wholeCourtOnly: true });
    const selected = slots.find(slot => slot.id === slotId);
    if (!selected) return null;
    const result = await readWholeCourtPrice({ ...query, slotId }, authorization, correlationId, { fetchImpl, now, signal });
    if (!result || result.expiresAt <= now()) return null;
    return {
      slot: { stationId, slotId, roomId: selected.roomId, startsAt: new Date(selected.startsAt).toISOString(),
        endsAt: new Date(selected.endsAt).toISOString() },
      quote: { amountMinor: result.quote.wholeCourtMinor, currency: result.quote.currency, expiresAt: result.expiresAt },
    };
  } catch (error) {
    if (error instanceof GameCreateScheduleReadError && [400, 409].includes(error.status)) return null;
    throw error;
  }
}

// The local route trusts only the verified profile and the server's account
// mapping. The caller must inject the provider and CUP readers.
export function createIsolatedLevelPublicWholeCourtOwnerRoutes({ lookupActor, vivaFetch, now = Date.now, ...options }, store) {
  if (typeof lookupActor !== 'function' || typeof vivaFetch !== 'function'
    || typeof store?.readIssuedPaymentDraft !== 'function') throw new TypeError('whole-court draft owners are unavailable');
  const profileFetch = createVivaFetch(vivaFetch);
  const authenticate = (bearer, signal) => readServerActor(bearer, signal, profileFetch, lookupActor);
  const owners = { ...options, authenticateVivaBearer: authenticate, readDraft: store.readIssuedPaymentDraft, vivaFetch,
    now, requireDraftRevision: true };
  const draft = createIsolatedLevelPublicWholeCourtDraft({ authenticate, draftStore: store,
    readSelection: (actor, command, authorization, signal) =>
      readDraftSelection(actor, command, authorization, { fetchImpl: vivaFetch, now, signal }) });
  const prepare = createLevelPublicWholeCourtOwnerPreparation(owners);
  const pay = createIsolatedLevelPublicWholeCourtOwnerPayment(owners, store);
  return request => {
    const url = new URL(request.url);
    if (url.protocol === 'http:' && url.hostname === '127.0.0.1' && !url.search) {
      if (url.pathname === LEVEL_PUBLIC_WHOLE_COURT_DRAFT) return draft(request);
      if (url.pathname === LEVEL_PUBLIC_WHOLE_COURT_PREPARE) return prepare(request);
      if (url.pathname === LEVEL_PUBLIC_WHOLE_COURT_PAY) return pay(request);
    }
    return Response.json({ code: 'NOT_FOUND' }, { status: 404, headers: { 'cache-control': 'no-store' } });
  };
}
