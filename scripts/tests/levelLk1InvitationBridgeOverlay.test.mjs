import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { composeLevelLk1InvitationBridge } from '../patch_level_lk1_invitation_bridge.mjs';

const capture = process.env.LK_LEVEL_LK1_BRIDGE_CAPTURE;
const combined = process.env.LK_LEVEL_LK1_BRIDGE_B3_CAPTURE;
const redRuntime = process.env.LK_LEVEL_LK1_BRIDGE_NODE_RED_ROOT;
const prepareId = 'legacy_roster_bridge_prepare_20260816';
const responseId = 'legacy_roster_bridge_response_20260816';
const requestId = 'legacy_roster_bridge_http_20260816';
const command = 'CONFIRM_LEGACY_PERSONAL_INVITATION';

for (const [label, path] of [['captured LK1', capture], ['captured LK1 with LEVEL B3', combined]]) {
  test(`${label} changes only the invitation bridge and returns safe transport errors`, { skip: !path }, () => {
    const originalBytes = readFileSync(path);
    const original = JSON.parse(originalBytes);
    const { candidateBytes, report } = composeLevelLk1InvitationBridge(originalBytes);
    const candidate = JSON.parse(candidateBytes);
    assert.equal(report.sourceGraphSha256, report.inverseGraphSha256);
    assert.equal(report.rollbackFileSha256, report.contract.sourceSha256);
    assert.equal(report.liveMutationAuthorized, false);
    const changed = candidate.filter((node, index) => JSON.stringify(node) !== JSON.stringify(original[index]));
    assert.deepEqual(changed.map(node => node.id), [prepareId, requestId, responseId]);
    assert.equal(candidate.find(node => node.id === requestId).senderr, false);
    assert.deepEqual(candidate.filter(node => node.z === '8cb78548819553d0'), original.filter(node => node.z === '8cb78548819553d0'));
    assert.throws(() => composeLevelLk1InvitationBridge(Buffer.concat([originalBytes, Buffer.from(' ')])), /preimage drift/);

    const execute = (id, flow = candidate) => new Function('msg', 'env', flow.find(node => node.id === id).func);
    const values = { PADLHUB_LEGACY_ROSTER_BRIDGE_ENABLED: 'true', PADLHUB_PLATFORM_INTERNAL_API_BASE_URL: 'http://127.0.0.1:19000/internal/api/v1',
      PADLHUB_PLATFORM_TENANT_KEY: 'synthetic', PADLHUB_LEGACY_ROSTER_TOKEN: 'synthetic-fixture-server-token-at-least-32-chars' };
    const env = { get: key => values[key] };
    const input = (verb = command) => ({ req: { params: { gameId: 'old-fixture-game' }, headers: {
      authorization: 'Bearer fixture', 'idempotency-key': 'level-invite:fixture',
    } }, payload: { command: verb, ...(verb === command ? { recipientClientId: 'fixture-recipient' } : {}) } });
    const prepare = execute(prepareId);
    const response = execute(responseId);
    assert.equal(prepare(input(), { get() {} })[1].payload.code, 'LEGACY_GAME_BRIDGE_DISABLED');
    assert.equal(prepare(input('READ_OWN_PROMOTION'), env)[1].payload.code, 'LEGACY_GAME_COMMAND_INVALID');
    assert.deepEqual(prepare(input('JOIN_WAITLIST'), env), execute(prepareId, original)(input('JOIN_WAITLIST'), env));
    const [forward] = prepare(input(), env);
    assert.equal(forward.followRedirects, false);
    assert.equal(forward.requestTimeout, 5000);
    assert.deepEqual(forward.payload, { command, recipientClientId: 'fixture-recipient' });
    const [projection, transportError] = response({ ...forward, statusCode: 'ECONNREFUSED', payload: 'synthetic raw transport diagnostic' });
    assert.equal(projection, null);
    assert.equal(transportError.statusCode, 503);
    assert.equal(transportError.payload.code, 'LEGACY_GAME_BRIDGE_UPSTREAM_FAILED');
    assert.doesNotMatch(JSON.stringify(transportError.payload), /raw transport diagnostic/);
    const [write, success] = response({ ...forward, statusCode: 200, payload: { legacyGameId: 'old-fixture-game',
      recipientClientId: 'fixture-recipient', canonicalGameId: '238df6f5-fec4-44dd-ad8c-39e98ade8366',
      invitationId: '238df6f5-fec4-44dd-ad8c-39e98ade8367' } });
    assert.equal(write, null);
    assert.equal(success.payload.recipientClientId, 'fixture-recipient');
  });
}

test('isolated Node-RED responds on disabled, accepted, redirected, and refused connections',
  { skip: !capture || !redRuntime }, async () => {
    const require = createRequire(join(redRuntime, 'package.json'));
    const red = require('node-red');
    assert.equal(require('node-red/package.json').version, '4.0.9');
    const env = {
      PADLHUB_LEGACY_ROSTER_BRIDGE_ENABLED: 'false',
      PADLHUB_PLATFORM_INTERNAL_API_BASE_URL: '',
      PADLHUB_PLATFORM_TENANT_KEY: 'synthetic',
      PADLHUB_LEGACY_ROSTER_TOKEN: 'synthetic-fixture-server-token-at-least-32-chars',
      NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1',
    };
    const previousEnv = new Map(Object.keys(env).map(key => [key, process.env[key]]));
    const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const close = server => server.listening ? new Promise(resolve => server.close(resolve)) : Promise.resolve();
    const origin = server => 'http://127.0.0.1:' + server.address().port;
    const grant = { legacyGameId: 'old-fixture-game', recipientClientId: 'fixture-recipient',
      canonicalGameId: '238df6f5-fec4-44dd-ad8c-39e98ade8366', invitationId: '238df6f5-fec4-44dd-ad8c-39e98ade8367' };
    let mode = 'confirm';
    const upstreamRequests = [];
    const backend = createServer((request, reply) => {
      upstreamRequests.push(request.url);
      if (mode === 'redirect') {
        reply.writeHead(307, { Location: origin(backend) + '/unexpected-redirect' }).end();
      } else {
        reply.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(grant));
      }
    });
    const redApp = require('express')();
    const server = createServer(redApp);
    const userDir = await mkdtemp(join(tmpdir(), 'level-lk1-invitation-'));
    let started = false;
    try {
      await listen(backend);
      env.PADLHUB_PLATFORM_INTERNAL_API_BASE_URL = origin(backend) + '/internal/api/v1';
      for (const [key, value] of Object.entries(env)) process.env[key] = value;
      const { candidateBytes } = composeLevelLk1InvitationBridge(readFileSync(capture));
      const tab = '4b91e2a2413688db';
      const ingress = 'legacy_roster_bridge_post_20260816';
      const ids = new Set([tab, ingress, prepareId, requestId, responseId, 'legacy_roster_bridge_http_response_20260816']);
      const fixture = JSON.parse(candidateBytes).filter(node => ids.has(node.id)).map(node => {
        if (node.id === tab) return { ...node, env: [] };
        // The confirmation response must use the existing HTTP reply output.
        return node.id === responseId ? { ...node, wires: [[], node.wires[1]] } : node;
      });
      assert.equal(fixture.length, ids.size);
      const flowFile = join(userDir, 'flows.json');
      await writeFile(flowFile, JSON.stringify(fixture), { mode: 0o600 });
      red.init(server, { userDir, flowFile, httpAdminRoot: false, httpNodeRoot: '/', disableEditor: true,
        logging: { console: { level: 'off', metrics: false, audit: false } } });
      redApp.use('/', red.httpNode);
      await red.start();
      started = true;
      await listen(server);
      for (let attempt = 0; attempt < 100 && !red.nodes.getNode(ingress); attempt++) await delay(25);
      assert.ok(red.nodes.getNode(ingress));
      const post = () => fetch(origin(server) + '/lk/games/old-fixture-game/roster-command', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer fixture',
          'Idempotency-Key': 'level-invite:fixture' },
        body: JSON.stringify({ command, recipientClientId: 'fixture-recipient' }), signal: AbortSignal.timeout(6000),
      });
      const disabled = await post();
      assert.equal(disabled.status, 503);
      assert.equal((await disabled.json()).code, 'LEGACY_GAME_BRIDGE_DISABLED');
      assert.equal(upstreamRequests.length, 0);

      process.env.PADLHUB_LEGACY_ROSTER_BRIDGE_ENABLED = 'true';
      const accepted = await post();
      assert.equal(accepted.status, 200);
      assert.deepEqual(await accepted.json(), grant);
      const expectedPath = '/internal/api/v1/synthetic/legacy-games/old-fixture-game/roster-commands';
      assert.deepEqual(upstreamRequests, [expectedPath]);

      mode = 'redirect';
      const redirected = await post();
      assert.equal(redirected.status, 503);
      assert.equal((await redirected.json()).code, 'LEGACY_GAME_BRIDGE_UPSTREAM_FAILED');
      assert.deepEqual(upstreamRequests, [expectedPath, expectedPath]);
      await close(backend);
      const refused = await post();
      assert.equal(refused.status, 503);
      assert.equal((await refused.json()).code, 'LEGACY_GAME_BRIDGE_UPSTREAM_FAILED');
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
