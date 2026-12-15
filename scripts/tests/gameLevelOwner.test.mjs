import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { connectGameRuntime } from '../lib/gameLevelChannels.mjs';
import { withSplitSeat } from '../lib/legacySplitReserveSource.mjs';
import { levelGamePolicyContract } from '../nodered_level_game_nodes/d04.js';

const credential = () => randomBytes(32).toString('hex');
const rosterOrigin = 'http://127.0.0.1:8800/internal/api/v1';
const expected = { tenantId: 'fixture', revision: 3, corridor: { lowerOffset: 0, upperOffset: 0 } };

test('only the authorized PG actor and exact stored range can get a short-lived roster receipt', async () => {
  const marker = { tenantKey: 'fixture', phase: 'CANONICAL', handoffId: randomUUID(), canonicalId: randomUUID() };
  const game = { id: 'test-game', tenantKey: 'fixture', revision: 4, status: 'PAID',
    metadata: { levelRosterOwner: marker }, settings: { levelRestriction: null } };
  const snapshot = { ...marker, clientId: 'actor', actorUserId: randomUUID(), legacyGameId: game.id, valid: true,
    invitationId: null, reservationId: null, minLevel: null, maxLevel: null, phone: '7'.padEnd(11, '0'),
    canonicalRevision: 7, policyRevision: 3 };
  const rosterToken = credential(), rulesToken = credential(), evaluationToken = credential();
  const key = randomUUID();
  const request = { gameId: game.id, action: 'JOIN_GAME', authorization: 'Bearer fixture', idempotencyKey: key };
  let override = {}, rows = [game];
  const options = { expected, rulesToken, evaluationToken, rosterOrigin, rosterToken,
    games: { find(query, opts) {
      assert.equal(query.tenantKey, 'fixture');
      assert.equal(opts.readConcern.level, 'majority');
      return { toArray: async () => rows };
    } },
    transport: async (url, { method, headers, body, redirect }) => {
      assert.equal(redirect, 'error');
      const response = value => ({ status: 200, url, headers: new Headers({ 'Content-Type': 'application/json' }),
        json: async () => value });
      if (url.startsWith(rosterOrigin + '/')) {
        assert.equal(headers['X-Phub-Legacy-Roster-Token'], rosterToken);
        assert.equal(headers.Authorization, request.authorization);
        assert.deepEqual(JSON.parse(body), { command: 'READ_OWN_GAME_ADMISSION' });
        return response({ ...snapshot, ...override });
      }
      if (method === 'GET') return response({ ...expected, schemaVersion: 1, modeSource: 'SETTINGS', mode: 'ENFORCE',
        enforced: true, shadow: false, corridorEnforced: true, networkScope: 'ALL_STATIONS', corridorApplied: true });
      const { action, requestId } = JSON.parse(body);
      return response({ schemaVersion: 1, policySource: 'SETTINGS', policyContract: levelGamePolicyContract,
        action, requestId, tenantId: game.tenantKey, activityId: game.id, clientId: snapshot.clientId,
        policyRevision: 3, revision: 3, gameContextRevision: '4', individualRuleState: 'RESOLVED',
        mode: 'ENFORCE', shadow: false, anchor: null, enforced: true, decision: 'ALLOW', code: 'UNRESTRICTED', player: null,
        individualRange: null, corridorApplied: false, effectiveRange: null, networkRange: null,
        rule: null, retryable: false, evaluatedAt: new Date().toISOString() });
    } };
  const run = await connectGameRuntime(options);
  const proof = await run(request);
  const tuple = ['LK1-D04', game.tenantKey, game.id, marker.canonicalId, marker.handoffId,
    snapshot.actorUserId, snapshot.clientId, request.action, null, key, 7, '4', 3, null, null, proof.requestId, proof.issuedAt];
  assert.equal(proof.ticket, createHmac('sha256', rosterToken).update(JSON.stringify(tuple)).digest('hex'));
  for (override of [{ valid: false }, { minLevel: 3 }, { canonicalId: randomUUID() }, { reservationId: randomUUID() },
    { policyRevision: 4 }, { tenantKey: 'other' }, { handoffId: randomUUID() }]) await assert.rejects(run(request));
  override = {};
  await assert.rejects(run({ ...request, idempotencyKey: '' }));
  await assert.rejects(run({ ...request, action: 'PROMOTE_GAME_WAITLIST' }));
  rows = [game, game];
  await assert.rejects(run(request));
  await assert.rejects(connectGameRuntime({ ...options, rosterToken: evaluationToken }));
  await assert.rejects(connectGameRuntime({ ...options, rosterOrigin: 'https://example.invalid' }));
});

test('scoped checkout does not claim another owner’s request or allow a seatless scoped dispatch', () => {
  const fn = new Function('msg', 'env', withSplitSeat("msg._splitCtx={action:'join'}; return [msg];", 'prepare', true));
  const env = { get: key => key === 'PADLHUB_LEGACY_ROSTER_BRIDGE_ENABLED' ? 'true' : null };
  assert.deepEqual(fn({}, env), [{ _splitCtx: { action: 'join' } }]);
  assert.equal(fn({ _levelSeatRead: true }, env)[1].statusCode, 409);
});
