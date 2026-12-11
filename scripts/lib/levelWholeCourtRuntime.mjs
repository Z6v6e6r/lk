import { createWholeCourtDraftIssuer } from './levelWholeCourtDraft.mjs';
import { createLevelPublicWholeCourtOwnerPreparation, LEVEL_PUBLIC_WHOLE_COURT_PREPARE } from './levelPublicWholeCourtPreparation.mjs';
import { createLevelWholeCourtIssuedDraftReader } from './levelWholeCourtIssuedDraftRead.mjs';

// Only the verified private router can supply a signed actor. Public requests
// never receive the internal actor digest and cannot submit proof objects.
export function createLevelWholeCourtRuntime({ db, mongoClient, tenantId, lookupActor, acceptsDraft, commandIds, cupOrigin, cupToken,
  vivaFetch = fetch, cupFetch = fetch, now = Date.now }) {
  if (lookupActor && tenantId !== undefined) {
    const resolve = lookupActor;
    lookupActor = async (...args) => {
      const actor = await resolve(...args);
      return actor?.tenantId === tenantId ? actor : null;
    };
  }
  const issue = mongoClient ? createWholeCourtDraftIssuer({ db, mongoClient, tenantId, lookupActor, acceptsDraft, commandIds, vivaFetch, now }) : null;
  if (!lookupActor) {
    if (typeof tenantId !== 'string' || !/^[a-f0-9-]{36}$/.test(tenantId)) throw Error('Trusted tenant missing');
    // A verified Viva profile selects exactly one issued identity in this tenant.
    // The subsequent key + immutable claim read checks the complete original.
    lookupActor = async (tenantKey, providerClientId, signal, draftId) => {
      const cursor = db.collection('lk_level_whole_court_drafts').find(
        { tenantId, tenantKey, providerClientId, draftId },
        { readPreference: 'primary', readConcern: { level: 'majority' }, collation: { locale: 'simple' },
          projection: { _id: 0, tenantId: 1, tenantKey: 1, providerClientId: 1, actorId: 1 },
          maxTimeMS: 3000, signal },
      );
      const rows = await cursor.limit(2).toArray();
      return rows.length === 1 && rows[0].tenantId === tenantId ? rows[0] : null;
    };
  }
  const read = createLevelWholeCourtIssuedDraftReader(db);
  const prepare = createLevelPublicWholeCourtOwnerPreparation({
    readIssuedPaymentDraft: async (...args) => {
      const row = await read(...args);
      return !acceptsDraft || acceptsDraft(row) ? row : null;
    },
    acceptsAmount: acceptsDraft,
    lookupActor, cupOrigin, cupToken, vivaFetch, cupFetch, now,
  });
  const request = (authorization, command) => new Request('http://127.0.0.1' + LEVEL_PUBLIC_WHOLE_COURT_PREPARE, {
    method: 'POST', headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify(command), signal: AbortSignal.timeout(18000),
  });
  return {
    ...(issue ? { levelWholeCourtDraftV1: issue } : {}),
    async levelWholeCourtPrepareV1({ authorization, command }) {
      const response = await prepare(request(authorization, command));
      return { status: response.status, body: await response.json() };
    },
    async levelWholeCourtAdmissionV1({ authorization, actor, command }) {
      if (!actor) return { status: 403 };
      const result = await prepare(request(authorization, command), actor);
      return result instanceof Response ? { status: result.status } : result;
    },
  };
}
