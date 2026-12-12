import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const identityFields = ['tenantId', 'tenantKey', 'actorId', 'providerClientId'];
const draftFields = [...identityFields, 'slotId', 'stationId', 'roomId', 'startsAt', 'endsAt', 'draftId',
  'operationId', 'revision', 'levelRestriction', 'expiresAt', 'initialQuote', 'draftClaimId'];
const id = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,160}$/.test(value);
const majority = { readConcern: { level: 'majority' }, readPreference: 'primary' };
const projection = { _id: 0, ...Object.fromEntries(draftFields.map(key => [key, 1])) };

// Read the same row and issue claim as the existing whole-court draft owner.
// The route receives only this reader and has no access to the payment store.
export function createLevelWholeCourtIssuedDraftReader(db) {
  const drafts = db.collection('lk_level_whole_court_drafts');
  const claims = db.collection('lk_level_whole_court_claims');
  return async (actor, draftId, signal) => {
    signal?.throwIfAborted();
    if (!id(draftId) || !identityFields.every(key => id(actor?.[key]))) return null;
    const owner = Object.fromEntries(identityFields.map(key => [key, actor[key]]));
    const key = createHash('sha256').update(JSON.stringify([actor.tenantId, actor.actorId, draftId])).digest('hex');
    const draft = await drafts.findOne({ _id: key, ...owner, draftId }, { ...majority, projection, signal });
    if (!draft || !Object.keys(owner).every(field => draft[field] === owner[field])
      || draft.draftId !== draftId || !/^draft-command:[a-f\d]{64}$/.test(draft.draftClaimId ?? '')) return null;
    const claim = await claims.findOne({ _id: draft.draftClaimId }, { ...majority, signal, projection: { draft: 1 } });
    return isDeepStrictEqual(claim?.draft, draft) ? draft : null;
  };
}
