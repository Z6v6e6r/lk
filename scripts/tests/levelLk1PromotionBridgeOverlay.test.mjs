import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { composeLevelLk1PromotionBridge } from '../patch_level_lk1_promotion_bridge.mjs';

const capture = process.env.LK_LEVEL_LK1_BRIDGE_CAPTURE;
const combined = process.env.LK_LEVEL_LK1_BRIDGE_B3_CAPTURE;
const redRuntime = process.env.LK_LEVEL_LK1_BRIDGE_NODE_RED_ROOT;
const prepareId = 'legacy_roster_bridge_prepare_20260816';
const responseId = 'legacy_roster_bridge_response_20260816';
const requestId = 'legacy_roster_bridge_http_20260816';
const buildId = 'legacy_roster_bridge_build_20260816';
const ackId = 'legacy_roster_bridge_ack_20260816';
const uid = n => '11111111-1111-4111-8111-0000000000' + String(n).padStart(2, '0');
const userId = uid(1);
const canonicalGameId = uid(2);
const entryId = uid(3);
const otherEntryId = uid(4);
const waitCommandId = uid(5);
const promoteCommandId = uid(6);
const otherUserId = uid(7);
const legacyGameId = 'fixture-game';
const recipient = { userId, legacyClientId: 'viva-recipient', displayName: 'Fixture Player',
  phoneE164: '+79990000001', levelLabel: 'C', levelValue: 3 };
const env = { get: key => ({ PADLHUB_LEGACY_ROSTER_BRIDGE_ENABLED: 'true',
  PADLHUB_PLATFORM_INTERNAL_API_BASE_URL: 'http://127.0.0.1:19000/internal/api/v1', PADLHUB_PLATFORM_TENANT_KEY: 'synthetic',
  PADLHUB_LEGACY_ROSTER_TOKEN: 'synthetic-fixture-server-token-at-least-32-chars' })[key] };
const functions = graph => Object.fromEntries([['prepare', prepareId], ['response', responseId], ['build', buildId], ['ack', ackId]]
  .map(([name, id]) => [name, new Function('msg', 'env', graph.find(node => node.id === id).func)]));
const inbound = (command, extra = {}) => ({ req: { params: { gameId: legacyGameId }, headers: {
  authorization: 'Bearer fixture', 'idempotency-key': 'level-promotion:fixture',
} }, payload: { command, ...extra } });
const observed = (command, overrides = {}) => ({ _legacyRosterBridge: { gameId: legacyGameId, command }, statusCode: 200,
  payload: { commandId: command === 'JOIN_WAITLIST' ? waitCommandId : promoteCommandId,
    projection: { legacyGameId, canonicalGameId, waitlistEntryId: entryId, player: recipient,
      aggregateRevision: command === 'JOIN_WAITLIST' ? 8 : 10,
      relation: command === 'JOIN_WAITLIST' ? 'WAITLISTED' : 'PARTICIPANT', ...overrides } } });
const other = { id: 'existing-member', phone: '79990000002', status: 'WAITLIST' };
const unwaited = () => ({ id: legacyGameId, status: 'PAID', revision: 3, updatedAt: '2026-12-03T12:00:00.000Z',
  participants: [], waitlist: [other], invite: { waitlistEnabled: true } });
const applyFixtureAck = (before, updateMsg) => ({ ...before, ...updateMsg.payload[1].$set,
  revision: before.revision + (updateMsg.payload[1].$inc?.revision ?? 0) });

for (const [label, path, withInvitation] of [['captured LK1', capture, false], ['B3 plus invitation', combined, true]]) {
  test(`${label} promotion projects only the accepted waitlist entry and fences stale reentry`, { skip: !path }, () => {
    const sourceBytes = readFileSync(path);
    const { candidateBytes, report } = composeLevelLk1PromotionBridge(sourceBytes, { withInvitation });
    const source = JSON.parse(sourceBytes);
    const graph = JSON.parse(candidateBytes);
    const f = functions(graph);
    const stock = functions(source);
    assert.equal(report.sourceGraphSha256, report.inverseGraphSha256);
    assert.equal(report.contract.sourceSha256, report.rollbackFileSha256);
    assert.equal(report.liveMutationAuthorized, false);
    assert.equal(graph.length, source.length);
    assert.equal(graph.find(node => node.id === requestId).senderr, false);
    assert.deepEqual(graph.filter(node => node.z === '8cb78548819553d0'), source.filter(node => node.z === '8cb78548819553d0'));
    assert.deepEqual(graph.find(node => node.id === ackId), source.find(node => node.id === ackId));
    assert.throws(() => composeLevelLk1PromotionBridge(Buffer.concat([sourceBytes, Buffer.from(' ')])), /preimage drift/);

    const enrollment = inbound('JOIN_WAITLIST');
    const promotion = inbound('READ_OWN_PROMOTION');
    assert.equal(f.prepare(structuredClone(promotion), { get() {} })[1].payload.code, 'LEGACY_GAME_BRIDGE_DISABLED');
    for (const body of [inbound('JOIN_WAITLIST', { waitlistEntryId: entryId }),
      inbound('READ_OWN_PROMOTION', { invitationId: uid(20) }), inbound('READ_OWN_PROMOTION', { waitlistEntryId: entryId })]) {
      assert.equal(f.prepare(body, env)[1].payload.code, 'LEGACY_GAME_COMMAND_INVALID');
    }
    assert.deepEqual(f.prepare(inbound('JOIN_GAME'), env), stock.prepare(inbound('JOIN_GAME'), env));
    for (const input of [enrollment, promotion]) {
      const [transport] = f.prepare(input, env);
      assert.equal(transport.followRedirects, false);
      assert.equal(transport.requestTimeout, 5000);
      assert.deepEqual(transport.payload, { command: input._legacyRosterBridge.command });
    }
    const empty = f.response({ _legacyRosterBridge: { command: 'READ_OWN_PROMOTION' }, statusCode: 204 }, env);
    assert.equal(empty[0], null);
    assert.equal(empty[1].statusCode, 204);
    for (const overrides of [{ waitlistEntryId: undefined }, { canonicalGameId: 'foreign' }, { relation: 'WAITLISTED' },
      { reservationId: uid(20) }, { legacyGameId: 'different-game' }]) {
      const [write, error] = f.response(observed('READ_OWN_PROMOTION', overrides), env);
      assert.equal(write, null);
      assert.equal(error.statusCode, 503);
    }
    const [withoutId, missing] = f.response(observed('JOIN_WAITLIST', { waitlistEntryId: undefined }), env);
    assert.equal(withoutId, null);
    assert.equal(missing.statusCode, 503);

    const initial = unwaited();
    function project(command, games, overrides = {}, replayed = false) {
      const upstream = observed(command, overrides);
      upstream.payload.replayed = replayed;
      const [message] = f.response(upstream, env);
      assert.ok(message);
      return f.build({ ...message, payload: games }, env);
    }
    const [accepted] = project('JOIN_WAITLIST', [initial]);
    assert.equal(accepted.payload[1].$set.waitlist[1].waitlistEntryId, entryId);
    assert.equal(accepted.payload[1].$set.waitlist[1].id, recipient.legacyClientId);
    assert.equal(accepted.payload[1].$set.metadata.canonicalRosterProjection.playerRevisions[userId], 8);
    const waitlisted = applyFixtureAck(initial, accepted);
    const [queuedWrite, queuedReplay] = project('JOIN_WAITLIST', [waitlisted], {}, true);
    assert.equal(queuedWrite, null);
    assert.equal(queuedReplay.payload.projection.waitlistEntryId, entryId);

    const [promotionWrite] = project('READ_OWN_PROMOTION', [waitlisted]);
    assert.deepEqual(promotionWrite.payload[0], { id: legacyGameId, archived: { $ne: true },
      membershipMutation: { $exists: false }, status: 'PAID', participants: [], waitlist: waitlisted.waitlist,
      'metadata.canonicalRosterProjection.canonicalGameId': canonicalGameId,
      ['metadata.canonicalRosterProjection.playerRevisions.' + userId]: 8,
      updatedAt: waitlisted.updatedAt, revision: waitlisted.revision });
    assert.deepEqual(promotionWrite.payload[1].$set.waitlist, [other]);
    assert.equal(promotionWrite.payload[1].$set.participants[0].waitlistEntryId, entryId);
    assert.equal(promotionWrite.payload[1].$set.metadata.canonicalRosterProjection.playerRevisions[userId], 10);
    const promoted = applyFixtureAck(waitlisted, promotionWrite);
    const [duplicate, replay] = project('READ_OWN_PROMOTION', [promoted]);
    assert.equal(duplicate, null);
    assert.equal(replay.payload.replayed, true);

    const queueLeft = { ...waitlisted, waitlist: [other] };
    const [replayWrite, , replayHold] = project('JOIN_WAITLIST', [queueLeft], {}, true);
    assert.equal(replayWrite, null);
    assert.equal(replayHold.statusCode, 409);
    const [malformedWrite, , malformedHold] = project('JOIN_WAITLIST', [{ ...initial, participants: {} }]);
    assert.equal(malformedWrite, null);
    assert.equal(malformedHold.statusCode, 409);
    for (const mutate of [
      game => { game.waitlist = [other]; },
      game => { game.waitlist[1].waitlistEntryId = otherEntryId; },
      game => { game.waitlist[1].canonicalUserId = otherUserId; },
      game => { game.waitlist[1].status = 'LEFT'; },
      game => { game.waitlist.push({ ...game.waitlist[1] }); },
      game => { game.metadata.canonicalRosterProjection.canonicalGameId = uid(21); },
      game => { delete game.metadata.canonicalRosterProjection.canonicalGameId; },
      game => { game.metadata.canonicalRosterProjection.playerRevisions[userId] = 11; },
      game => { game.membershipMutation = { owner: 'legacy' }; },
      game => { game.status = 'CANCELLED'; },
    ]) {
      const changed = structuredClone(waitlisted);
      mutate(changed);
      const [stale, skipped] = project('READ_OWN_PROMOTION', [changed]);
      assert.equal(stale, null);
      assert.equal(skipped.statusCode, 204);
    }

    const conflict = f.ack({ ...promotionWrite, payload: { acknowledged: true, matchedCount: 0 } });
    assert.equal(conflict[0], null);
    assert.equal(conflict[1]._legacyRosterBridge.retryCount, 1);
    const afterLeaveAndReentry = structuredClone(waitlisted);
    afterLeaveAndReentry.waitlist[1].waitlistEntryId = otherEntryId;
    const retriedRead = f.build({ ...conflict[1], payload: [afterLeaveAndReentry] });
    assert.equal(retriedRead[0], null);
    assert.equal(retriedRead[1].statusCode, 204);

    const [otherWrite] = project('JOIN_GAME', [waitlisted], { waitlistEntryId: undefined, player: {
      ...recipient, userId: otherUserId, phoneE164: '+79990000003', legacyClientId: 'different-person',
    } });
    assert.equal(otherWrite.payload[1].$set.metadata.canonicalRosterProjection.playerRevisions[userId], 8);
    if (withInvitation) {
      const [invite] = f.prepare(inbound('CONFIRM_LEGACY_PERSONAL_INVITATION', { recipientClientId: 'viva-recipient' }), env);
      assert.equal(invite.payload.recipientClientId, 'viva-recipient');
    }
  });
}

test('isolated Node-RED preserves the mirrored accepted row and refuses a superseded promotion',
  { skip: !capture || !redRuntime }, async () => {
    const require = createRequire(join(redRuntime, 'package.json'));
    const red = require('node-red');
    assert.equal(require('node-red/package.json').version, '4.0.9');
    const settings = { PADLHUB_LEGACY_ROSTER_BRIDGE_ENABLED: 'true', PADLHUB_PLATFORM_INTERNAL_API_BASE_URL: '',
      PADLHUB_PLATFORM_TENANT_KEY: 'synthetic', PADLHUB_LEGACY_ROSTER_TOKEN: 'synthetic-fixture-server-token-at-least-32-chars',
      NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' };
    const previousEnv = new Map(Object.keys(settings).map(key => [key, process.env[key]]));
    const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const close = server => server.listening ? new Promise(resolve => server.close(resolve)) : Promise.resolve();
    const origin = server => 'http://127.0.0.1:' + server.address().port;
    let game = unwaited();
    let writes = 0;
    let upstreamRevision = 10;
    let backendError;
    let repositoryError;
    const backend = createServer(async (request, reply) => {
      try {
        assert.equal(request.url, '/internal/api/v1/synthetic/legacy-games/fixture-game/roster-commands');
        assert.equal(request.headers.authorization, 'Bearer fixture');
        assert.equal(request.headers['x-phub-legacy-roster-token'], settings.PADLHUB_LEGACY_ROSTER_TOKEN);
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks));
        assert.ok(['JOIN_WAITLIST', 'READ_OWN_PROMOTION'].includes(body.command));
        assert.deepEqual(Object.keys(body), ['command']);
        const result = observed(body.command, body.command === 'READ_OWN_PROMOTION'
          ? { aggregateRevision: upstreamRevision } : {}).payload;
        reply.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
      } catch (error) {
        backendError = error;
        reply.writeHead(500).end();
      }
    });
    const redApp = require('express')();
    const server = createServer(redApp);
    const userDir = await mkdtemp(join(tmpdir(), 'level-lk1-promotion-'));
    const date = '2026-12-03T12:15:00.000Z';
    const fixtureRead = (msg) => {
      msg.payload = [structuredClone(game)];
      return msg;
    };
    const fixtureWrite = (msg) => {
      try {
        const [query] = JSON.parse(JSON.stringify(msg.payload));
        assert.deepEqual(query.membershipMutation, { $exists: false });
        assert.equal(query.status, game.status);
        assert.deepEqual(query.waitlist, game.waitlist);
        assert.deepEqual(query.participants, game.participants);
        assert.equal(query.revision, game.revision);
        assert.equal(query.updatedAt, game.updatedAt);
        game = JSON.parse(JSON.stringify(applyFixtureAck(game, msg)));
        writes += 1;
        msg.payload = { acknowledged: true, matchedCount: 1 };
      } catch (error) {
        repositoryError = error;
        msg.error = true;
      }
      return msg;
    };
    let started = false;
    try {
      await listen(backend);
      settings.PADLHUB_PLATFORM_INTERNAL_API_BASE_URL = origin(backend) + '/internal/api/v1';
      for (const [key, value] of Object.entries(settings)) process.env[key] = value;
      const { candidateBytes } = composeLevelLk1PromotionBridge(readFileSync(combined ?? capture), { withInvitation: true });
      const tab = '4b91e2a2413688db';
      const ingress = 'legacy_roster_bridge_post_20260816';
      const find = 'legacy_roster_bridge_find_20260816';
      const update = 'legacy_roster_bridge_update_20260816';
      const ids = new Set([tab, ingress, prepareId, requestId, responseId, buildId, ackId, find, update,
        'legacy_roster_bridge_http_response_20260816']);
      const fixture = JSON.parse(candidateBytes).filter(node => ids.has(node.id)).map(node => {
        if (node.id === tab) return { ...node, env: [] };
        if (node.id === ackId) return { ...node, wires: [...node.wires.slice(0, 3), []] };
        if (node.id === find || node.id === update) return { id: node.id, type: 'function', z: node.z, x: node.x, y: node.y,
          name: 'synthetic repository', func: 'return global.get("' + (node.id === find ? 'fixtureRead' : 'fixtureWrite') + '")(msg);',
          outputs: 1, wires: node.wires };
        return node;
      });
      assert.equal(fixture.length, ids.size);
      const flowFile = join(userDir, 'flows.json');
      await writeFile(flowFile, JSON.stringify(fixture), { mode: 0o600 });
      red.init(server, { userDir, flowFile, httpAdminRoot: false, httpNodeRoot: '/', disableEditor: true,
        functionGlobalContext: { fixtureRead, fixtureWrite }, logging: { console: { level: 'off', metrics: false, audit: false } } });
      redApp.use('/', red.httpNode);
      await red.start();
      started = true;
      await listen(server);
      for (let attempt = 0; attempt < 100 && !red.nodes.getNode(ingress); attempt++) await delay(25);
      assert.ok(red.nodes.getNode(ingress));
      const post = (command) => fetch(origin(server) + '/lk/games/fixture-game/roster-command', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer fixture',
          'Idempotency-Key': 'level-promotion:fixture' },
        body: JSON.stringify({ command }), signal: AbortSignal.timeout(6000),
      });
      const queued = await post('JOIN_WAITLIST');
      assert.equal(repositoryError, undefined);
      assert.equal(backendError, undefined);
      assert.equal(queued.status, 200);
      assert.equal((await queued.json()).projection.waitlistEntryId, entryId);
      assert.equal(game.waitlist[1].waitlistEntryId, entryId);
      const localWaitlist = structuredClone(game);
      assert.equal(writes, 1);
      const promoted = await post('READ_OWN_PROMOTION');
      assert.equal(promoted.status, 200);
      assert.equal((await promoted.json()).projection.waitlistEntryId, entryId);
      assert.equal(game.participants[0].waitlistEntryId, entryId);
      const replay = await post('READ_OWN_PROMOTION');
      assert.equal(replay.status, 200);
      assert.equal((await replay.json()).replayed, true);
      assert.equal(writes, 2);

      game = { ...localWaitlist, revision: 6, updatedAt: date };
      game.waitlist[1].waitlistEntryId = otherEntryId;
      game.metadata.canonicalRosterProjection.playerRevisions[userId] = 11;
      upstreamRevision = 12;
      const stale = await post('READ_OWN_PROMOTION');
      assert.equal(stale.status, 204);
      assert.equal(game.waitlist[1].waitlistEntryId, otherEntryId);
      assert.equal(writes, 2);
      assert.equal(backendError, undefined);
    } finally {
      if (started) await red.stop();
      await Promise.all([close(backend), close(server)]);
      await rm(userDir, { recursive: true, force: true });
      for (const [key, value] of previousEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
