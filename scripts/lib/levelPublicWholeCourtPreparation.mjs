import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { GameCreateScheduleReadError, gameCreateSlotId, readGameCreateSchedule } from './gameCreateScheduleRead.mjs';
import { createVivaFetch } from './vivaUserAgent.mjs';

export const LEVEL_PUBLIC_WHOLE_COURT_PREPARE = '/lk/level/whole-court/prepare';
export const LEVEL_WHOLE_COURT_PREPARE_BODY_LIMIT = 1024;

const ruleSource = readFileSync(new URL('../nodered_level_game_nodes/rule.js', import.meta.url), 'utf8');
const d04Source = readFileSync(new URL('../nodered_level_game_nodes/d04.js', import.meta.url), 'utf8');
const { levelGameExplicit, levelGamePolicyContract, levelGameD04Result } = new Function(
  ruleSource + '\n' + d04Source + '\nreturn {levelGameExplicit, levelGamePolicyContract, levelGameD04Result};',
)();

const tenantKey = 'iSkq6G';
const profileUrl = 'https://api.vivacrm.ru/end-user/api/v1/' + tenantKey + '/profile';
const id = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,160}$/.test(value);
const money = value => Number.isSafeInteger(value) && value > 0 && value <= 10_000_000;
const instant = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const dayAt = value => new Date(value + 10_800_000).toISOString().slice(0, 10);
const actorFields = ['tenantId', 'tenantKey', 'actorId', 'providerClientId'];
const bearerPattern = /^Bearer [A-Za-z0-9._~-]{20,12000}$/;
const reply = (status, body) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const refusal = (status, code) => reply(status, { code });
const unavailable = () => refusal(503, 'WHOLE_COURT_PREPARATION_UNAVAILABLE');

export async function readWholeCourtJson(body, limit) {
  const reader = body?.getReader();
  if (!reader) return null;
  let length = 0;
  const parts = [];
  try {
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      length += part.value.byteLength;
      if (length > limit) {
        await reader.cancel();
        return null;
      }
      parts.push(part.value);
    }
    const value = JSON.parse(Buffer.concat(parts).toString('utf8'));
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } finally {
    reader.releaseLock();
  }
}

async function boundJson(response, url) {
  if (response.status !== 200 || response.url !== url || response.redirected
    || !response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    await response.body?.cancel();
    return null;
  }
  return readWholeCourtJson(response.body, 8192);
}

function normalizedPhone(value) {
  if (typeof value !== 'string' || value.length > 40 || !/^\+?[\d\s()-]+$/.test(value)) return null;
  const digits = value.replace(/\D/g, '');
  const phone = digits.length === 10 ? '7' + digits
    : digits.length === 11 && digits.startsWith('8') ? '7' + digits.slice(1) : digits;
  return /^\d{10,15}$/.test(phone) ? phone : null;
}

async function readActor(authorization, signal, vivaFetch, lookupActor, draftId) {
  const response = await vivaFetch(profileUrl, {
    method: 'GET', redirect: 'error', cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    headers: { accept: 'application/json', authorization },
  });
  if ([401, 403].includes(response.status)) {
    await response.body?.cancel();
    return null;
  }
  const profile = await boundJson(response, profileUrl);
  if (!profile) throw Error('Whole-court actor profile unavailable');
  const aliases = [profile.id, profile.clientId, profile.data?.id, profile.data?.clientId].filter(value => value != null);
  const [providerClientId] = aliases;
  if (!id(providerClientId) || !aliases.every(value => value === providerClientId)) return null;
  const actor = await lookupActor(tenantKey, providerClientId, signal, draftId);
  if (!actorFields.every(key => id(actor?.[key])) || actor.tenantKey !== tenantKey
    || actor.providerClientId !== providerClientId) return null;
  const phones = [profile.phone, profile.phoneNumber, profile.data?.phone, profile.data?.phoneNumber]
    .filter(value => value != null && value !== '').map(normalizedPhone);
  if (phones.length && (!phones[0] || !phones.every(value => value === phones[0]))) return null;
  return { ...Object.fromEntries(actorFields.map(key => [key, actor[key]])),
    ...(phones[0] ? { providerPhone: phones[0] } : {}) };
}

async function readAdmission(actor, draft, restriction, { cupFetch, cupUrl, cupToken, now, signal }) {
  const body = {
    requestId: randomUUID(), activityId: draft.draftId, action: 'CREATE_GAME', tenantId: actor.tenantKey,
    clientId: actor.providerClientId, ...(actor.providerPhone ? { phone: actor.providerPhone } : {}),
    minLevel: restriction?.minLevel ?? null, maxLevel: restriction?.maxLevel ?? null,
    policyContract: levelGamePolicyContract, gameContext: { revision: draft.revision, individualRuleState: 'RESOLVED' },
  };
  const startedAt = now();
  const response = await cupFetch(cupUrl, {
    method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    headers: { 'content-type': 'application/json', 'x-cup-game-eligibility-token': cupToken },
    body: JSON.stringify(body),
  });
  const result = await boundJson(response, cupUrl);
  const verdict = levelGameD04Result(result, body, startedAt, now());
  if (!verdict || verdict.code === 'SOURCE_UNAVAILABLE') return null;
  return { ...verdict, mode: result.mode, expiresAt: Date.parse(result.evaluatedAt) + 10_000 };
}

function readWindow(draft, now) {
  if (!id(draft.stationId) || !id(draft.roomId) || !instant(draft.startsAt) || !instant(draft.endsAt)) return null;
  const startsAt = Date.parse(draft.startsAt);
  const endsAt = Date.parse(draft.endsAt);
  const durationMinutes = (endsAt - startsAt) / 60_000;
  const day = dayAt(startsAt);
  if (startsAt <= now || ![60, 90, 120].includes(durationMinutes) || dayAt(endsAt) !== day
    || draft.slotId !== gameCreateSlotId(draft.roomId, startsAt, endsAt)) return null;
  return { day, durationMinutes, startsAt };
}

// The local ingress injects the LK1 identity and issued-draft owners explicitly.
// Success is bound evidence for the UI, not an admission or authorization to pay.
export function createLevelPublicWholeCourtOwnerPreparation({
  lookupActor, readIssuedPaymentDraft, acceptsAmount, vivaFetch, cupFetch, cupOrigin, cupToken, now = Date.now,
}) {
  if (![lookupActor, readIssuedPaymentDraft, vivaFetch, cupFetch, now].every(value => typeof value === 'function')
    || typeof cupOrigin !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(cupOrigin)
    || Number(cupOrigin.split(':').at(-1)) > 65535
    || typeof cupToken !== 'string' || !/^[!-~]{24,512}$/.test(cupToken)) {
    throw new TypeError('Whole-court prepare owners unavailable');
  }
  const profileFetch = createVivaFetch(vivaFetch);
  const cupUrl = cupOrigin + '/api/internal/game-eligibility/evaluate';

  return async (request, verifiedActor) => {
    const url = new URL(request.url);
    if (url.pathname !== LEVEL_PUBLIC_WHOLE_COURT_PREPARE || url.search) return refusal(404, 'NOT_FOUND');
    if (request.method !== 'POST') return refusal(405, 'METHOD_NOT_ALLOWED');
    const authorization = request.headers.get('authorization');
    if (!bearerPattern.test(authorization ?? '')) return refusal(401, 'ACTOR_REQUIRED');
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) {
      return refusal(415, 'WHOLE_COURT_REQUEST_INVALID');
    }

    let body;
    try {
      body = await readWholeCourtJson(request.body, LEVEL_WHOLE_COURT_PREPARE_BODY_LIMIT);
    } catch {
      return refusal(400, 'WHOLE_COURT_REQUEST_INVALID');
    }
    if (!body || Object.keys(body).sort().join(',') !== 'acceptedAmountMinor,draftId,draftRevision,operationId'
      || ![body.draftId, body.draftRevision, body.operationId].every(id) || !money(body.acceptedAmountMinor)) {
      return refusal(400, 'WHOLE_COURT_REQUEST_INVALID');
    }

    try {
      const { signal } = request;
      const actor = await readActor(authorization, signal, profileFetch, lookupActor, body.draftId);
      if (!actor || (verifiedActor && !actorFields.every(key => actor[key] === verifiedActor[key]))) return refusal(401, 'ACTOR_REQUIRED');
      const draft = await readIssuedPaymentDraft(actor, body.draftId, signal);
      if (!draft || draft.draftId !== body.draftId || !actorFields.every(key => draft[key] === actor[key])) {
        return refusal(404, 'DRAFT_NOT_FOUND');
      }
      const restriction = levelGameExplicit(draft.levelRestriction);
      const window = readWindow(draft, now());
      if (draft.operationId !== body.operationId || draft.revision !== body.draftRevision || !window || !restriction) {
        return refusal(409, 'WHOLE_COURT_DRAFT_UNVERIFIED');
      }
      if (!Number.isSafeInteger(draft.expiresAt) || draft.expiresAt <= now()) {
        return refusal(409, 'WHOLE_COURT_DRAFT_EXPIRED');
      }
      const quote = await readGameCreateSchedule({ authorization, correlationId: randomUUID(), signal,
        query: { stationId: draft.stationId, slotId: draft.slotId, day: window.day,
          durationMinutes: window.durationMinutes } }, { fetchImpl: vivaFetch, now, wholeCourtOnly: true });
      const observedAt = Date.parse(quote.observedAt);
      const quoteExpiresAt = Date.parse(quote.expiresAt);
      if (!money(quote.wholeCourtMinor) || quote.currency !== 'RUB' || !Number.isFinite(observedAt)
        || observedAt > now() || quoteExpiresAt - observedAt !== 30_000 || quoteExpiresAt <= now()) return unavailable();
      if (quote.wholeCourtMinor !== body.acceptedAmountMinor
        || (acceptsAmount && !acceptsAmount({ ...draft, initialQuote: { amountMinor: quote.wholeCourtMinor, currency: quote.currency } })))
        return refusal(409, 'WHOLE_COURT_PRICE_CHANGED');

      const admission = await readAdmission(actor, draft, restriction.rule, { cupFetch, cupUrl, cupToken, now, signal });
      if (!admission) return unavailable();
      const expiresAt = Math.min(draft.expiresAt, window.startsAt, quoteExpiresAt, admission.expiresAt);
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= now()) return unavailable();
      if (!admission.allow) return refusal(409, 'WHOLE_COURT_LEVEL_DENIED');
      signal.throwIfAborted();

      const result = reply(200, {
        state: 'PREPARED_FOR_PAYMENT_ADMISSION', draftId: draft.draftId, draftRevision: draft.revision,
        operationId: draft.operationId, slotId: draft.slotId, stationId: draft.stationId, roomId: draft.roomId,
        startsAt: draft.startsAt, endsAt: draft.endsAt, amountMinor: quote.wholeCourtMinor, currency: 'RUB',
        levelRestriction: restriction.rule, expiresAt,
      });
      if (!verifiedActor) return result;
      const actorHash = 'sha256:' + createHash('sha256')
        .update(JSON.stringify(actorFields.map(key => actor[key]))).digest('hex');
      return { status: 200, body: await result.json(), mode: admission.mode, actorHash };
    } catch (error) {
      if (error instanceof GameCreateScheduleReadError && error.status === 409) {
        return refusal(409, 'WHOLE_COURT_SLOT_CHANGED');
      }
      return unavailable();
    }
  };
}

export const parseWholeCourtRule = levelGameExplicit;
export async function readWholeCourtActor(authorization, signal, vivaFetch, lookupActor) {
  if (!bearerPattern.test(authorization ?? '')) return null;
  return readActor(authorization, signal, createVivaFetch(vivaFetch), lookupActor);
}
