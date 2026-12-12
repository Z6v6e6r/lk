import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readGameCreateSchedule } from './gameCreateScheduleRead.mjs';
import { readWholeCourtActor, parseWholeCourtRule } from './levelPublicWholeCourtPreparation.mjs';
import { createLevelWholeCourtIssuedDraftReader } from './levelWholeCourtIssuedDraftRead.mjs';

// Draft/claim format from the LK1 issuer (2ce53745). No checkout or payment writer.
const digest = tuple => createHash('sha256').update(JSON.stringify(tuple)).digest('hex');
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/;
const majority = { readConcern: { level: 'majority' }, readPreference: 'primary' };
const reject = (status, code) => ({ status, body: { code } });
const conflict = () => reject(409, 'WHOLE_COURT_DRAFT_CONFLICT');

export function createWholeCourtDraftIssuer({ db, mongoClient, lookupActor, tenantId, vivaFetch, acceptsDraft, commandIds, now = Date.now }) {
  if (!mongoClient?.withSession || typeof lookupActor !== 'function' || typeof tenantId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(tenantId))
    throw Error('Trusted draft issuer unavailable');
  const claims = db.collection('lk_level_whole_court_claims');
  const drafts = db.collection('lk_level_whole_court_drafts');
  const read = createLevelWholeCourtIssuedDraftReader(db);
  return async ({ authorization, command: input }) => {
    try {
      const rule = parseWholeCourtRule(input?.levelRestriction);
      if (!rule || !input || Object.keys(input).sort().join(',') !== 'day,durationMinutes,levelRestriction,nonce,slotId,stationId'
        || typeof input.nonce !== 'string' || !uuid.test(input.nonce)
        || typeof input.slotId !== 'string' || !/^[a-f0-9]{64}$/.test(input.slotId)
        || typeof input.stationId !== 'string' || typeof input.day !== 'string'
        || ![60,90,120].includes(input.durationMinutes)) return reject(400, 'WHOLE_COURT_REQUEST_INVALID');
      const command = structuredClone({ ...input, levelRestriction: rule.rule });
      const signal = AbortSignal.timeout(18000);
      const profile = await readWholeCourtActor(authorization, signal, vivaFetch, lookupActor);
      if (profile?.tenantId !== tenantId) return reject(401, 'ACTOR_REQUIRED');
      const { tenantKey, actorId, providerClientId } = profile;
      const actor = { tenantId, tenantKey, actorId, providerClientId };
      const key = value => digest([tenantId, actorId, value]);
      const draftClaimId = 'draft-command:' + key(command.nonce);
      const result = async saved => {
        if (!isDeepStrictEqual(saved?.command, command) || saved?.draft?.draftClaimId !== draftClaimId) return conflict();
        const d = await read(actor, saved.draft.draftId, signal);
        if (!d || !isDeepStrictEqual(d, saved.draft) || d.expiresAt <= now()
          || (acceptsDraft && !acceptsDraft(d))) return conflict();
        if (commandIds) {
          const ids = commandIds(actor, command.nonce);
          if (ids.draftId !== d.draftId || ids.operationId !== d.operationId) return conflict();
        }
        return { status: 200, body: { state: 'DRAFT_ISSUED', draftId: d.draftId, operationId: d.operationId,
          draftRevision: d.revision, stationId: d.stationId, slotId: d.slotId, roomId: d.roomId, startsAt: d.startsAt,
          endsAt: d.endsAt, expiresAt: d.expiresAt, levelRestriction: d.levelRestriction,
          amountMinor: d.initialQuote.amountMinor, currency: d.initialQuote.currency, quoteExpiresAt: d.initialQuote.expiresAt } };
      };
      const original = () => claims.findOne({ _id: draftClaimId }, { ...majority, signal });
      const prior = await original();
      if (prior) return await result(prior);
      const { stationId, slotId, day, durationMinutes } = command;
      const query = { stationId, day, durationMinutes };
      const options = { fetchImpl: vivaFetch, now, wholeCourtOnly: true };
      const request = { authorization, correlationId: randomUUID(), signal };
      const { slots } = await readGameCreateSchedule({ ...request, query }, options);
      const matches = slots.filter(slot => slot.id === slotId);
      if (matches.length !== 1) return conflict();
      const quote = await readGameCreateSchedule({ ...request, query: { ...query, slotId } }, options);
      const [slot] = matches;
      const initialQuote = { amountMinor: quote.wholeCourtMinor, currency: quote.currency, expiresAt: Date.parse(quote.expiresAt) };
      if (!Number.isSafeInteger(initialQuote.amountMinor) || initialQuote.amountMinor < 1
        || initialQuote.amountMinor > 10_000_000 || initialQuote.currency !== 'RUB') return conflict();
      const ids = commandIds ? commandIds(actor, command.nonce) : { draftId: randomUUID(), operationId: randomUUID() };
      const draft = { ...actor, draftClaimId, ...ids, revision: randomUUID(),
        stationId, slotId, roomId: slot.roomId, startsAt: new Date(slot.startsAt).toISOString(),
        endsAt: new Date(slot.endsAt).toISOString(), levelRestriction: rule.rule, initialQuote,
        expiresAt: Math.min(Date.parse(slot.startsAt), now() + 600000) };
      if (acceptsDraft && !acceptsDraft(draft)) return conflict();
      try {
        await mongoClient.withSession(session => session.withTransaction(async () => {
          signal.throwIfAborted();
          if (!(initialQuote.expiresAt > now() && draft.expiresAt > now())) throw Error('Draft expired');
          await claims.insertOne({ _id: draftClaimId, command, draft }, { session });
          await drafts.insertOne({ _id: key(draft.draftId), ...draft }, { session });
        }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority', j: true }, readPreference: 'primary' }));
      } catch (error) {
        if (error?.code !== 11000) throw error;
      }
      return await result(await original());
    } catch { return reject(503, 'WHOLE_COURT_DRAFT_UNAVAILABLE'); }
  };
}
