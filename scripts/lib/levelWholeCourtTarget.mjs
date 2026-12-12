import { createHash } from 'node:crypto';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const id = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString() === value;
const day = v => new Date(Date.parse(v) + 10800000).toISOString().slice(0, 10);
const hash = text => createHash('sha256').update(text, 'utf8').digest('hex');
const scopedUuid = text => {
  const bytes = Buffer.from(hash(text).slice(0, 32), 'hex');
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  return bytes.toString('hex').replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');
};

// LK2 commercialCreateDraftGameId and bookedOperationAdmissionId use the
// very same Idempotency-Key. The server still verifies the signed request.
export function wholeCourtCommandIds({ tenantId, actorId }, nonce) {
  if (![tenantId, actorId, nonce].every(x => typeof x === 'string' && uuid.test(x)))
    throw Error('WHOLE_COURT_BINDING_INVALID');
  const scope = [tenantId, actorId, 'sha256:' + hash(nonce)].join('\0');
  return {
    draftId: scopedUuid('game-commercial-create:v1\0draft-game-id\0' + scope),
    operationId: scopedUuid('booked-operation-admission:v1\0lk2-api\0' + scope),
  };
}

// Read the operator's single exact checkout target. No public actor selector,
// fallback lookup by phone or issuance from an earlier request.
export function bindWholeCourtTarget(env) {
  const raw = env?.LK1_WHOLE_COURT_CHECKOUT_TARGET;
  if (env?.LK1_WHOLE_COURT_CHECKOUT_ENABLED !== 'true' || typeof raw !== 'string' || raw.length > 2048)
    throw Error('WHOLE_COURT_TARGET_UNAVAILABLE');
  const p = JSON.parse(raw);
  if (!p || Object.keys(p).sort().join(',') !== 'actorId,amountMinor,endsAt,providerClientId,roomId,startsAt,stationId,tenantId'
    || ![p.tenantId, p.actorId].every(v => typeof v === 'string' && uuid.test(v))
    || ![p.providerClientId, p.stationId, p.roomId].every(v => typeof v === 'string' && id.test(v))
    || ![p.startsAt, p.endsAt].every(iso) || Date.parse(p.startsAt) % 60000 !== 0 || day(p.startsAt) !== day(p.endsAt)
    || ![60, 90, 120].includes((Date.parse(p.endsAt) - Date.parse(p.startsAt)) / 60000)
    || !Number.isSafeInteger(p.amountMinor) || p.amountMinor < 1 || p.amountMinor > 10000000)
    throw Error('WHOLE_COURT_TARGET_INVALID');
  const actor = Object.freeze({ tenantId: p.tenantId, tenantKey: 'iSkq6G', actorId: p.actorId, providerClientId: p.providerClientId });
  return Object.freeze({
    tenantId: p.tenantId,
    lookupActor: async (tenantKey, clientId) => tenantKey === actor.tenantKey && clientId === actor.providerClientId ? actor : null,
    acceptsDraft: draft => ['tenantId', 'actorId', 'providerClientId', 'stationId', 'roomId', 'startsAt', 'endsAt']
      .every(k => draft?.[k] === p[k]) && draft?.initialQuote?.amountMinor === p.amountMinor
      && draft.initialQuote.currency === 'RUB',
    commandIds: wholeCourtCommandIds,
  });
}
