import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { gameCreateSlotId } from './gameCreateScheduleRead.mjs';

export const LEVEL_WHOLE_COURT_DRAFTS = 'lk_level_whole_court_drafts';
export const LEVEL_WHOLE_COURT_OPERATIONS = 'lk_level_whole_court_operations';
export const LEVEL_WHOLE_COURT_CLAIMS = 'lk_level_whole_court_claims';

const identityFields = ['tenantId', 'tenantKey', 'actorId', 'providerClientId'];
const targetFields = ['slotId', 'stationId', 'roomId', 'startsAt', 'endsAt'];
const draftFields = [...identityFields, ...targetFields, 'draftId', 'operationId', 'revision', 'levelRestriction'];
const statusFields = [...identityFields, 'draftId', 'operationId', 'amountMinor', 'currency', 'state',
  'providerTransactionId', 'checkout', 'settlementId'];
const ruleSource = readFileSync(new URL('../nodered_level_game_nodes/rule.js', import.meta.url), 'utf8');
const readRule = new Function(ruleSource + '\nreturn levelGameExplicit;')();

const id = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,160}$/.test(value);
const iso = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)
  && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString() === (value.length === 20 ? value.replace('Z', '.000Z') : value);
const dayAt = milliseconds => new Date(milliseconds + 10_800_000).toISOString().slice(0, 10);
const pick = (record, fields) => Object.fromEntries(fields.filter(key => Object.hasOwn(record, key)).map(key => [key, record[key]]));
const projection = fields => ({ _id: 0, ...Object.fromEntries(fields.map(key => [key, 1])) });
const same = (left, right, fields) => fields.every(key => left?.[key] === right?.[key]);
const hash = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const validIdentity = actor => identityFields.every(key => id(actor?.[key]));
const attemptConflict = new Error('LK1 whole-court operation conflict');
const majority = { readConcern: { level: 'majority' }, readPreference: 'primary' };

export const levelWholeCourtDraftKey = (actor, draftId) => hash([actor.tenantId, actor.actorId, draftId]);

function boundQuote(actor, draft, quote, admission) {
  const binding = { ...pick(actor, identityFields), draftId: draft.draftId,
    operationId: draft.operationId, draftRevision: draft.revision };
  const bindingFields = Object.keys(binding);
  return same(quote, binding, bindingFields) && same(admission, binding, bindingFields)
    && same(quote, draft, targetFields) && id(quote.quoteId)
    && Number.isSafeInteger(quote.amountMinor) && quote.amountMinor > 0 && quote.amountMinor <= 10_000_000
    && quote.currency === 'RUB';
}

function currentAdmission(admission, actor, draft, now) {
  const anchor = admission.anchor;
  const validAnchor = anchor?.schemaVersion === 1 && anchor.source === 'CUP_CANONICAL'
    && anchor.scale === 'padel-rating-grade-v1' && anchor.organizerClientId === actor.providerClientId
    && typeof anchor.ratingNumeric === 'number' && anchor.ratingNumeric >= 1 && anchor.ratingNumeric <= 7
    && Number(anchor.ratingNumeric.toFixed(5)) === anchor.ratingNumeric && iso(anchor.capturedAt);
  return admission.decision === 'ALLOW' && ['OFF', 'SHADOW', 'ENFORCE'].includes(admission.mode)
    && (validAnchor || (anchor === null && admission.mode !== 'ENFORCE'))
    && Number.isSafeInteger(admission.policyRevision) && admission.policyRevision >= 0
    && Number.isSafeInteger(admission.expiresAt) && admission.expiresAt > now
    && isDeepStrictEqual(draft.levelRestriction, admission.levelRestriction);
}

function replayMatches(original, draft, quote) {
  return same(original, draft, [...identityFields, ...targetFields, 'draftId', 'operationId', 'revision'])
    && isDeepStrictEqual(original.levelRestriction, draft.levelRestriction)
    && original.amountMinor === quote.amountMinor && original.currency === quote.currency;
}

export function createLevelWholeCourtOperationStore({ mongoClient, db, now = Date.now }) {
  const drafts = db.collection(LEVEL_WHOLE_COURT_DRAFTS);
  const operations = db.collection(LEVEL_WHOLE_COURT_OPERATIONS);
  const claims = db.collection(LEVEL_WHOLE_COURT_CLAIMS);

  function actorDraftQuery(actor, draftId) {
    return { _id: levelWholeCourtDraftKey(actor, draftId), ...pick(actor, identityFields), draftId };
  }

  return {
    async readDraft(actor, draftId, signal) {
      signal?.throwIfAborted();
      if (!validIdentity(actor) || !id(draftId)) return null;
      return drafts.findOne(actorDraftQuery(actor, draftId), { ...majority, projection: projection(draftFields) });
    },

    async read(actor, draftId, signal) {
      signal?.throwIfAborted();
      if (!validIdentity(actor) || !id(draftId)) return null;
      return operations.findOne(actorDraftQuery(actor, draftId), { ...majority, projection: projection(statusFields) });
    },

    async enqueue({ actor, draft, quote, admission }, signal) {
      signal?.throwIfAborted();
      if (!validIdentity(actor) || !draft || !same(actor, draft, identityFields)
        || ![draft.draftId, draft.operationId, draft.revision, draft.stationId, draft.roomId].every(id)
        || !iso(draft.startsAt) || !iso(draft.endsAt) || !readRule(draft.levelRestriction)
        || !boundQuote(actor, draft, quote, admission)) return null;
      const start = Date.parse(draft.startsAt);
      const end = Date.parse(draft.endsAt);
      if (draft.startsAt !== new Date(start).toISOString() || draft.endsAt !== new Date(end).toISOString()
        || start % 60_000 !== 0 || ![60, 90, 120].includes((end - start) / 60_000)
        || dayAt(start) !== dayAt(end) || draft.slotId !== gameCreateSlotId(draft.roomId, start, end)) return null;

      const query = actorDraftQuery(actor, draft.draftId);
      const room = { tenantKey: actor.tenantKey, roomId: draft.roomId };
      const roomClaim = 'room:' + hash([actor.tenantKey, draft.roomId, dayAt(start)]);
      const operationClaim = 'operation:' + hash([actor.tenantKey, draft.operationId]);
      // A new room or operation claim may encounter a duplicate key instead of a
      // transient transaction error. Re-run the reads from a fresh snapshot in that case.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          return await mongoClient.withSession(session => session.withTransaction(async () => {
            signal?.throwIfAborted();
            const original = await operations.findOne({ _id: query._id }, { session });
            if (original) return replayMatches(original, draft, quote) ? pick(original, statusFields) : null;

            const current = await drafts.findOne(query, { session });
            const observedAt = now();
            if (!current || Object.hasOwn(current, 'paymentOperationId')
              || !isDeepStrictEqual(pick(current, draftFields), pick(draft, draftFields))
              || start <= observedAt || !Number.isSafeInteger(quote.expiresAt) || quote.expiresAt <= observedAt
              || !currentAdmission(admission, actor, draft, observedAt)) return null;

            // Every competing writer for the same provider court and day contends on
            // this document before checking the half-open interval against the ledger.
            await claims.updateOne({ _id: roomClaim }, { $inc: { revision: 1 } }, { upsert: true, session });
            const overlap = await operations.findOne({
              ...room, startsAt: { $lt: draft.endsAt }, endsAt: { $gt: draft.startsAt },
            }, { session, projection: { _id: 1 } });
            if (overlap || await claims.findOne({ _id: operationClaim }, { session })) throw attemptConflict;

            const payment = { _id: query._id, ...pick(current, draftFields), state: 'QUEUED',
              amountMinor: quote.amountMinor, currency: quote.currency, queuedAt: new Date(observedAt).toISOString(),
              quote: pick(quote, ['quoteId', 'expiresAt']),
              admission: {
                ...pick(admission, ['mode', 'policyRevision', 'expiresAt']),
                anchor: admission.anchor === null ? null : pick(admission.anchor,
                  ['schemaVersion', 'source', 'scale', 'organizerClientId', 'ratingNumeric', 'capturedAt']),
              },
            };
            const held = await drafts.updateOne({ ...query, revision: current.revision, paymentOperationId: { $exists: false } },
              { $set: { paymentOperationId: draft.operationId } }, { session });
            if (held.modifiedCount !== 1) throw attemptConflict;

            const finalNow = now();
            signal?.throwIfAborted();
            if (start <= finalNow || quote.expiresAt <= finalNow || admission.expiresAt <= finalNow) throw attemptConflict;
            await claims.insertOne({ _id: operationClaim, draftKey: query._id }, { session });
            await operations.insertOne(payment, { session });
            return pick(payment, statusFields);
          }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority', j: true }, readPreference: 'primary' }));
        } catch (error) {
          if (error === attemptConflict) return null;
          if (error?.code !== 11000 || attempt === 2) throw error;
        }
      }
    },
  };
}
