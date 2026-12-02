import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { gameCreateSlotId } from './gameCreateScheduleRead.mjs';

export const LEVEL_WHOLE_COURT_DRAFTS = 'lk_level_whole_court_drafts';
export const LEVEL_WHOLE_COURT_OPERATIONS = 'lk_level_whole_court_operations';
export const LEVEL_WHOLE_COURT_CLAIMS = 'lk_level_whole_court_claims';

const identityFields = ['tenantId', 'tenantKey', 'actorId', 'providerClientId'];
const targetFields = ['slotId', 'stationId', 'roomId', 'startsAt', 'endsAt'];
const draftFields = [...identityFields, ...targetFields, 'draftId', 'operationId', 'revision', 'levelRestriction',
  'expiresAt', 'initialQuote', 'draftClaimId'];
const commandFields = ['nonce', 'stationId', 'slotId', 'day', 'durationMinutes', 'levelRestriction'];
const statusFields = [...identityFields, 'draftId', 'operationId', 'revision', 'amountMinor', 'currency', 'state',
  'providerTransactionId', 'checkout', 'settlementId'];
const ruleSource = readFileSync(new URL('../nodered_level_game_nodes/rule.js', import.meta.url), 'utf8');
const readRule = new Function(ruleSource + '\nreturn levelGameExplicit;')();

const id = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,160}$/.test(value);
const uuid4 = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/;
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
const transactionOptions = { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority', j: true },
  readPreference: 'primary' };
const conflict = () => ({ state: 'CONFLICT' });

export const levelWholeCourtDraftKey = (actor, draftId) => hash([actor.tenantId, actor.actorId, draftId]);
const draftCommandKey = (actor, nonce) => 'draft-command:' + hash([actor.tenantId, actor.actorId, nonce]);

function validCommand(actor, command) {
  return validIdentity(actor) && command && Object.keys(command).length === commandFields.length
    && commandFields.every(key => Object.hasOwn(command, key))
    && typeof command.nonce === 'string' && uuid4.test(command.nonce) && id(command.stationId)
    && typeof command.slotId === 'string' && /^[a-f\d]{64}$/.test(command.slotId)
    && typeof command.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(command.day)
    && [60, 90, 120].includes(command.durationMinutes) && Boolean(readRule(command.levelRestriction));
}

function courtWindow(target) {
  if (!target || !id(target.stationId) || !id(target.roomId) || !iso(target.startsAt) || !iso(target.endsAt)) return null;
  const start = Date.parse(target.startsAt);
  const end = Date.parse(target.endsAt);
  const durationMinutes = (end - start) / 60_000;
  if (target.startsAt !== new Date(start).toISOString() || target.endsAt !== new Date(end).toISOString()
    || start % 60_000 !== 0 || ![60, 90, 120].includes(durationMinutes)
    || dayAt(start) !== dayAt(end) || target.slotId !== gameCreateSlotId(target.roomId, start, end)) return null;
  return { start, day: dayAt(start), durationMinutes };
}

const draftIsCurrent = (draft, now) => !Object.hasOwn(draft, 'expiresAt')
  || (Number.isSafeInteger(draft.expiresAt) && draft.expiresAt > now);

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

  async function issuedDraft(actor, command, options) {
    const saved = await claims.findOne({ _id: draftCommandKey(actor, command.nonce) }, options);
    if (!saved) return null;
    if (!same(saved.draft, actor, identityFields) || !isDeepStrictEqual(saved.command, command)
      || !id(saved.draft.draftId)) return conflict();
    const draft = await drafts.findOne(actorDraftQuery(actor, saved.draft.draftId),
      { ...options, projection: projection(draftFields) });
    return isDeepStrictEqual(draft, saved.draft) ? { state: 'ISSUED', draft } : conflict();
  }

  async function draftHasIssueClaim(draft, options) {
    if (typeof draft?.draftClaimId !== 'string' || !/^draft-command:[a-f\d]{64}$/.test(draft.draftClaimId)) return false;
    const saved = await claims.findOne({ _id: draft.draftClaimId }, options);
    return isDeepStrictEqual(saved?.draft, pick(draft, draftFields));
  }

  return {
    async readIssuedDraft(actor, command, signal) {
      signal?.throwIfAborted();
      return validCommand(actor, command) ? issuedDraft(actor, command, majority) : conflict();
    },

    async issueDraft({ actor, command, slot, quote }, signal) {
      signal?.throwIfAborted();
      if (!validCommand(actor, command)) return conflict();
      try {
        return await mongoClient.withSession(session => session.withTransaction(async () => {
          signal?.throwIfAborted();
          const existing = await issuedDraft(actor, command, { session });
          if (existing) return existing;
          const window = courtWindow(slot);
          const observedAt = now();
          if (!window || !same(slot, command, ['stationId', 'slotId'])
            || window.day !== command.day || window.durationMinutes !== command.durationMinutes
            || !Number.isSafeInteger(observedAt) || window.start <= observedAt
            || quote?.currency !== 'RUB' || !Number.isSafeInteger(quote.amountMinor)
            || quote.amountMinor < 1 || quote.amountMinor > 10_000_000
            || !Number.isSafeInteger(quote.expiresAt) || quote.expiresAt <= observedAt) return conflict();

          // Ten minutes is the lifetime of a new local draft. A nonce always
          // retains its original binding, including after the draft expires.
          const draftClaimId = draftCommandKey(actor, command.nonce);
          const draft = { ...pick(actor, identityFields), ...pick(slot, targetFields), draftClaimId,
            draftId: randomUUID(), operationId: randomUUID(), revision: randomUUID(),
            levelRestriction: command.levelRestriction, expiresAt: Math.min(window.start, observedAt + 600_000),
            initialQuote: pick(quote, ['amountMinor', 'currency', 'expiresAt']) };
          await claims.insertOne({ _id: draftClaimId, command, draft }, { session });
          await drafts.insertOne({ _id: levelWholeCourtDraftKey(actor, draft.draftId), ...draft }, { session });
          return { state: 'ISSUED', draft };
        }, transactionOptions));
      } catch (error) {
        if (error?.code !== 11000) throw error;
        // Simultaneous submissions may collide at first nonce insertion.
        // An unreadable claim is ambiguous and can be retried under the same nonce.
        const existing = await issuedDraft(actor, command, majority);
        if (!existing) throw error;
        return existing;
      }
    },

    async readDraft(actor, draftId, signal) {
      signal?.throwIfAborted();
      if (!validIdentity(actor) || !id(draftId)) return null;
      return drafts.findOne(actorDraftQuery(actor, draftId), { ...majority, projection: projection(draftFields) });
    },

    async readIssuedPaymentDraft(actor, draftId, signal) {
      signal?.throwIfAborted();
      if (!validIdentity(actor) || !id(draftId)) return null;
      const draft = await drafts.findOne(actorDraftQuery(actor, draftId), { ...majority, projection: projection(draftFields) });
      return await draftHasIssueClaim(draft, majority) ? draft : null;
    },

    async read(actor, draftId, signal) {
      signal?.throwIfAborted();
      if (!validIdentity(actor) || !id(draftId)) return null;
      return operations.findOne(actorDraftQuery(actor, draftId), { ...majority, projection: projection(statusFields) });
    },

    async enqueue({ actor, draft, quote, admission }, signal) {
      signal?.throwIfAborted();
      if (!validIdentity(actor) || !draft || !same(actor, draft, identityFields)
        || ![draft.draftId, draft.operationId, draft.revision].every(id) || !readRule(draft.levelRestriction)
        || !boundQuote(actor, draft, quote, admission)) return null;
      const window = courtWindow(draft);
      if (!window) return null;

      const query = actorDraftQuery(actor, draft.draftId);
      const room = { tenantKey: actor.tenantKey, roomId: draft.roomId };
      const roomClaim = 'room:' + hash([actor.tenantKey, draft.roomId, window.day]);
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
              || window.start <= observedAt || !draftIsCurrent(current, observedAt)
              || !Number.isSafeInteger(quote.expiresAt) || quote.expiresAt <= observedAt
              || !currentAdmission(admission, actor, draft, observedAt)) return null;
            if (Object.hasOwn(current, 'draftClaimId') && !await draftHasIssueClaim(current, { session })) return null;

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
            if (window.start <= finalNow || !draftIsCurrent(current, finalNow)
              || quote.expiresAt <= finalNow || admission.expiresAt <= finalNow) throw attemptConflict;
            await claims.insertOne({ _id: operationClaim, draftKey: query._id }, { session });
            await operations.insertOne(payment, { session });
            return pick(payment, statusFields);
          }, transactionOptions));
        } catch (error) {
          if (error === attemptConflict) return null;
          if (error?.code !== 11000 || attempt === 2) throw error;
        }
      }
    },
  };
}
