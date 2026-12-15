// Server-only adapter for LK #658 and CUP #260. The rules credential stays
// with the operator. Writers receive only the frozen, verified public policy.
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { levelGameReadRule } from '../nodered_level_game_nodes/rule.js';
import {
  levelGameAdmissionProof, levelGameStoredJoinContext, levelGameD04Result,
  levelGamePolicyContract, levelGameBindingId,
} from '../nodered_level_game_nodes/d04.js';

function requireGame(valid) {
  if (!valid) throw Error('GAME_ADMISSION_UNAVAILABLE');
}

async function cup(transport, route, header, token, body) {
  const url = 'http://127.0.0.1:3000/api/internal/' + route;
  const response = await transport(url, {
    method: body ? 'POST' : 'GET', redirect: 'error', cache: 'no-store',
    signal: AbortSignal.timeout(4500),
    headers: { [header]: token, Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  requireGame(response.status === 200 && !response.redirected && response.url === url
    && /^application\/json\b/i.test(response.headers.get('content-type')));
  return response.json();
}

function checkPolicy({ tenantId, revision, corridor }) {
  requireGame(levelGameBindingId(tenantId) && Number.isSafeInteger(revision) && revision > 0
    && [corridor?.lowerOffset, corridor?.upperOffset].every(n => Number.isFinite(n)
      && n >= 0 && n <= 6 && +n.toFixed(5) === n));
}

export async function readGamePolicy({ rulesToken, evaluationToken, expected, transport = fetch }) {
  checkPolicy(expected);
  requireGame(typeof rulesToken === 'string' && rulesToken.trim().length >= 32
    && typeof evaluationToken === 'string' && evaluationToken.trim().length >= 24
    && rulesToken.trim() !== evaluationToken.trim());
  const r = await cup(transport, 'game-restrictions/rules', 'x-cup-game-restrictions-token', rulesToken);
  requireGame(r.schemaVersion === 1 && r.modeSource === 'SETTINGS' && r.mode === 'ENFORCE'
    && r.enforced === true && r.shadow === false && r.corridorEnforced === true
    && r.networkScope === 'ALL_STATIONS' && r.corridorApplied === true && r.tenantId === expected.tenantId
    && r.revision === expected.revision && isDeepStrictEqual(r.corridor, expected.corridor));
  return Object.freeze({ tenantId: r.tenantId, revision: r.revision, corridor: Object.freeze({ ...r.corridor }) });
}

// No client-supplied identity, range, authorization verdict or grant is used.
// readOriginal is the admission owner's authenticated, current snapshot. The
// writer must commit against this same version and actor or reject the write.
export function gameAdmission({ policy, evaluationToken, readOriginal, transport = fetch }) {
  checkPolicy(policy);
  requireGame(typeof evaluationToken === 'string' && evaluationToken.trim().length >= 24);
  const { tenantId, revision, corridor } = policy;
  return async function decide({ action, gameId, authorization, invitationId, queueId, draft }) {
    requireGame(['CREATE_GAME', 'JOIN_GAME', 'JOIN_WAITLIST', 'PROMOTE_GAME_WAITLIST'].includes(action)
      && levelGameBindingId(gameId) && (!invitationId || action === 'JOIN_GAME')
      && (!queueId || action === 'PROMOTE_GAME_WAITLIST'));
    const create = action === 'CREATE_GAME', promotion = action === 'PROMOTE_GAME_WAITLIST';
    const original = create ? draft : await readOriginal({ tenantId, gameId, authorization, invitationId, queueId, action });
    const { game, actor, grant } = original;
    requireGame(original.verified === true && actor.tenantKey === tenantId && levelGameBindingId(actor.clientId)
      && game.id === gameId && game.tenantKey === tenantId && game.archived !== true
      && (create || (original.writerVerified === true && game.status === 'PAID')));
    const saved = levelGameReadRule(game.settings);
    requireGame(!create || saved);
    const request = {
      tenantId, clientId: actor.clientId, ...(actor.phone && { phone: actor.phone }),
      activityId: gameId, requestId: crypto.randomUUID(),
      // A verified publication that also takes a seat is a JOIN, as on SPLIT.
      action: action === 'JOIN_WAITLIST' || (create && draft.takesSeat === true) ? 'JOIN_GAME' : action,
      policyContract: levelGamePolicyContract, gameContext: levelGameStoredJoinContext(game, saved),
      minLevel: saved?.rule?.minLevel ?? null, maxLevel: saved?.rule?.maxLevel ?? null,
    };
    if (promotion || invitationId) {
      const reference = promotion ? queueId : invitationId;
      requireGame(levelGameBindingId(reference) && grant?.reference === reference && grant.gameId === gameId
        && grant.tenantKey === tenantId && grant.clientId === actor.clientId && grant.active === true
        && (promotion ? grant.kind === 'ACCEPTED_WAITLIST_PROMOTION' && grant.accepted === true
          : grant.kind === 'PERSONAL_INVITE' && !!actor.phone && grant.phone === actor.phone));
      request.admissionContext = levelGameAdmissionProof(crypto, evaluationToken, request, reference);
    }
    const start = Date.now();
    const r = await cup(transport, 'game-eligibility/evaluate', 'x-cup-game-eligibility-token', evaluationToken, request);
    const verdict = levelGameD04Result(r, request, start, Date.now());
    requireGame(verdict && r.mode === 'ENFORCE' && r.policyRevision === revision && r.revision === revision);
    if (saved?.rule) {
      const lower = +(request.minLevel - corridor.lowerOffset).toFixed(5);
      const upper = +(request.maxLevel + corridor.upperOffset).toFixed(5);
      requireGame(r.effectiveRange?.minLevel === Math.max(1, lower) && r.effectiveRange?.maxLevel === Math.min(7, upper)
        && r.networkRange?.clampedLower === (lower < 1) && r.networkRange?.clampedUpper === (upper > 7));
    }
    return Object.freeze({ allow: verdict.allow, code: r.code, revision, gameRevision: request.gameContext.revision,
      clientId: actor.clientId, gameId, requestId: request.requestId });
  };
}

// The existing roster owner authenticates the bearer and reads its original
// grant/accepted queue row. Browser fields are locators, never evidence.
export function connectGameWriter({ policy, evaluationToken, games, owner, transport }) {
  const tenantKey = policy.tenantId;
  requireGame(typeof owner?.readOwnAdmission === 'function' && typeof games?.find === 'function');
  return gameAdmission({ policy, evaluationToken, transport, async readOriginal(input) {
    const { gameId, authorization, action, invitationId, queueId } = input;
    requireGame(/^Bearer \S+$/i.test(authorization || ''));
    const snapshot = await owner.readOwnAdmission({ tenantKey, gameId, authorization, action, invitationId, queueId });
    const rows = await games.find({ id: gameId, tenantKey, archived: { $ne: true } }, {
      limit: 2, readConcern: { level: 'majority' }, maxTimeMS: 2000,
      projection: { _id: 0, id: 1, tenantKey: 1, status: 1, revision: 1, updatedAt: 1, settings: 1,
        'metadata.levelRosterOwner': 1 },
    }).toArray();
    const [game] = rows;
    const marker = game?.metadata?.levelRosterOwner;
    requireGame(rows.length === 1 && marker?.phase === 'CANONICAL' && marker.tenantKey === tenantKey
      && levelGameBindingId(marker.canonicalId) && levelGameBindingId(marker.handoffId)
      && snapshot.legacyGameId === gameId && snapshot.canonicalId === marker.canonicalId
      && snapshot.handoffId === marker.handoffId && snapshot.authorized === true
      && snapshot.gameRevision === levelGameStoredJoinContext(game).revision);
    return { verified: snapshot.verified, writerVerified: true, game, actor: snapshot.actor, grant: snapshot.grant };
  } });
}
