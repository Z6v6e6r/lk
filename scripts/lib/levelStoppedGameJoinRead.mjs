const identifier = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isId = (value) => typeof value === 'string' && identifier.test(value);
const isUuid = (value) => typeof value === 'string' && uuid.test(value);
const unavailable = () => ({ statusCode: 503, body: { state: 'RECOVERY_UNAVAILABLE' } });
const unknown = () => ({ statusCode: 404, body: { state: 'ORIGINAL_UNKNOWN' } });

function originalMatches(row, key, scope, stoppedAt) {
  const snapshotAt = Date.parse(row?.snapshotAt);
  return row?.readConcern === 'majority'
    && Date.parse(row.admittedAt) <= snapshotAt && snapshotAt < stoppedAt
    && row.tenantKey === key.tenantKey && row.actorClientId === key.actorClientId
    && row.gameId === key.gameId && row.operationId === key.operationId
    && row.canonicalGameId === scope.canonicalGameId
    && row.owner === scope.owner && row.epoch === scope.epoch;
}

// Only the integration host installs these ports. The browser supplies an
// opaque original locator. Verified scope and all owner locators come from
// separate server-side sources with custody of the original journal.
export function createStoppedGameJoinReader({ issuer, verifyActor, readStoppedScope, readOriginal,
  readSplitWaitlistPayment, now = Date.now }) {
  return async function readStoppedGameJoin({ method, authorization, gameId, operationId }) {
    if (method !== 'GET') return { statusCode: 405, body: { state: 'METHOD_NOT_ALLOWED' } };
    if (typeof authorization !== 'string' || !/^Bearer [^\s,]+$/i.test(authorization)) {
      return { statusCode: 401, body: { state: 'AUTH_REQUIRED' } };
    }
    if (!isId(gameId) || !isId(operationId)) return unknown();
    if (typeof issuer !== 'string' || issuer.trim() === '') return unavailable();

    try {
      const actor = await verifyActor(authorization);
      if (!actor || actor.issuer !== issuer || !isId(actor.clientId) || !isId(actor.tenantKey)) {
        return { statusCode: 401, body: { state: 'AUTH_REQUIRED' } };
      }
      const { tenantKey, clientId: actorClientId } = actor;
      const scopeKey = { tenantKey, gameId };
      const scope = { ...await readStoppedScope(scopeKey) };
      const stoppedAt = Date.parse(scope?.stoppedAt);
      const expiresAt = Date.parse(scope?.expiresAt);
      const readTime = now();
      if (scope?.mode !== 'STOP' || scope.tenantKey !== tenantKey || scope.gameId !== gameId
        || !isId(scope.owner) || !isId(scope.epoch) || !isUuid(scope.canonicalGameId)
        || !(stoppedAt <= readTime && readTime < expiresAt)) return unavailable();

      const sameStop = async () => {
        const current = await readStoppedScope(scopeKey);
        return now() < expiresAt && ['mode', 'tenantKey', 'gameId', 'canonicalGameId',
          'owner', 'epoch', 'stoppedAt', 'expiresAt'].every((key) => current?.[key] === scope[key]);
      };
      const key = { ...scopeKey, actorClientId, operationId };
      const original = await readOriginal(key);
      if (!originalMatches(original, key, scope, stoppedAt)) return unknown();

      if (original.kind === 'WAITLIST_SPLIT') {
        if (!isId(original.ownerOperationId) || ![original.reservationId, original.waitlistEntryId,
          original.eligibilityDecisionId].every(isUuid)) return unknown();
        const receipt = await readSplitWaitlistPayment({
          tenantKey, gameId, authorization,
          body: { command: 'READ_SPLIT_WAITLIST_PAYMENT', ownerOperationId: original.ownerOperationId },
        });
        if (receipt?.recoveryOnly !== true || receipt.ownerOperationId !== original.ownerOperationId
          || receipt.reservationId !== original.reservationId || receipt.waitlistEntryId !== original.waitlistEntryId
          || receipt.eligibilityDecisionId !== original.eligibilityDecisionId
          || !['ACTIVE', 'CONFIRMED', 'CANCELLED', 'EXPIRED'].includes(receipt.state)) return unknown();
        if (!(await sameStop())) return unavailable();
        return { statusCode: 200, body: { state: 'ORIGINAL_FOUND', operationId, reservationState: receipt.state } };
      }

      if (original.kind !== 'SPLIT_JOIN' || !['PENDING', 'RECORDED'].includes(original.state)) return unknown();
      if (!(await sameStop())) return unavailable();
      return { statusCode: 200, body: { state: 'ORIGINAL_FOUND', operationId, originalState: original.state } };
    } catch {
      return unavailable();
    }
  };
}
