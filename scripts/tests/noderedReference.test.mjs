import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { compareSources, readSources } from '../verify_nodered_reference.mjs';

const sources = readSources();
const scripts = new Map(sources.map(({ file, body }) => [
  file, new Script('(async () => {\n' + body + '\n})()', { filename: file }),
]));

// Only tracked snippets, synthetic messages and explicit doubles. No database or provider clients.
function run(file, msg, stubs = {}) {
  return scripts.get(file + '.js').runInNewContext({ msg, ...stubs }, { timeout: 1000 });
}

test('only enabled functions with exact source text on enabled tabs are counted', () => {
  const flow = [
    { id: 'tab', type: 'tab' },
    { id: 'off', type: 'tab', disabled: true },
    { id: 'first', z: 'tab', type: 'function', func: 'return msg;' },
    { id: 'copy', z: 'tab', type: 'function', func: 'return msg;' },
    { id: 'inactive', z: 'tab', type: 'function', func: 'return msg;', d: true },
    { id: 'disabledTab', z: 'off', type: 'function', func: 'return msg;' },
    { id: 'other', z: 'tab', type: 'template', func: 'return msg;' },
  ];
  const sample = [{ file: 'sample.js', body: 'return msg;' }];
  assert.deepEqual(compareSources(flow, sample), { files: 1, nodes: 2 });
  flow[2].func += ' ';
  assert.equal(compareSources(flow, sample).nodes, 1);
  flow[3].d = true;
  assert.throws(() => compareSources(flow, sample), /No matching function/);
  assert.throws(() => compareSources([...flow, flow[0]], sample), /duplicate/);
});

test('the final LF exception is limited to the gateway', () => {
  const flow = [{ type: 'tab', id: 'tab' }, { id: 'fn', type: 'function', z: 'tab', func: 'return msg;' }];
  const gateway = { file: 'residency_fpr_v5/gateway.js', body: 'return msg;\n' };
  assert.equal(compareSources(flow, [gateway]).nodes, 1);
  assert.throws(() => compareSources(flow, [{ ...gateway, file: 'other.js' }]), /No matching function/);
  flow[1].func += '\n';
  assert.equal(compareSources(flow, [gateway]).nodes, 1);
});

test('the offline CLI refuses a missing workspace without disclosing its path', () => {
  const cli = fileURLToPath(new URL('../verify_nodered_reference.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [cli, '--workspace', '/private/missing-flow-fixture'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.trim(), 'Invalid private workspace, graph or source inventory');
});

test('legacy batch is retired without a Viva request or a retry', async () => {
  const [http, retired] = await run('result/fn_result_viva_sync_request_prepare', { payload: { outboxId: 'old' } });
  assert.equal(http, null);
  assert.equal(retired.payload.retired, true);
  const [write, skip] = await run('result/fn_result_viva_sync_handle_response', retired);
  assert.equal(write, null);
  const [update] = await run('result/fn_result_viva_sync_finalize_batch', {
    _resultVivaSyncBatch: { tasks: [{}] }, payload: [skip.payload],
  });
  const result = update.payload[1].$set.vivaSync;
  assert.equal(result.status, 'NOT_REQUIRED');
  assert.equal(result.failures.length, 0);
});

test('results refuse a missing pending record and a second submission after confirmation', async () => {
  const confirm = await run('result/fn_result_confirm_prepare_ratings_query', { payload: [] });
  const submit = await run('result/fn_result_submit_build_insert', { payload: [{ status: 'CONFIRMED' }] });
  for (const [write, refusal] of [confirm, submit]) {
    assert.equal(write, null);
    assert.equal(refusal.statusCode, 409);
  }
});

test('confirmation requires an original key and does not acknowledge an ambiguous write', async () => {
  const file = 'games/fn_confirm_operation_receipt';
  const refused = await run(file, {});
  assert.equal(refused[5].payload.code, 'LK_CONFIRM_ORIGINAL_KEY_REQUIRED');
  const uncertain = await run(file, { _confirmReceipt: { phase: 'write' }, payload: { acknowledged: true } });
  assert(uncertain.slice(0, 5).every(value => value === null));
  assert.equal(uncertain[5].statusCode, 503);
  const repeated = await run(file, {
    _confirmReceipt: { phase: 'claim', id: 'existing' },
    payload: { acknowledged: true, matchedCount: 1, upsertedCount: 0 },
  });
  assert.equal(repeated[1], null);
  assert.equal(repeated[4].payload[0]._id, 'existing');
  assert.equal(repeated[4].payload[1].readConcern.level, 'majority');
});

test('FPR rejects unauthenticated actions and keeps unrelated requests on the original path', async () => {
  const gateway = 'residency_fpr_v5/gateway';
  const unrelated = { payload: { action: 'other' } };
  assert.equal((await run(gateway, unrelated))[0], unrelated);
  const payload = { action: 'fpr-v5-status', exerciseId: 'a', clientSubscriptionId: 'b', operationId: 'c' };
  const [next, denied] = await run(gateway, { req: { method: 'POST' }, payload });
  assert.equal(next, null);
  assert.equal(denied.statusCode, 401);
  const cors = 'subscription_booking/fn_subscription_booking_options';
  assert.equal((await run(cors, { req: { method: 'OPTIONS' } }))[0].statusCode, 204);
  assert.equal((await run(cors, { req: { method: 'GET' } }))[1]._subscriptionBooking.step, 'booked_operation_contract_probe');
});

test('CUP checks caller identity before level operations and fails closed on unavailable children', async () => {
  assert.equal((await run('player_level/prepare', { req: {} }))[1].statusCode, 401);
  const refused = await run('player_level/authorize', {
    statusCode: 200, payload: { id: 'me' }, _cupLevel: { operation: 'initialize', body: { clientId: 'another' } },
  });
  assert.equal(refused[1].statusCode, 403);
  const replies = [];
  const node = { send: value => replies.push(value), done() {} };
  let spawns = 0;
  const nodeChildProcess = { spawn() { spawns++; throw Error('offline'); } };
  await run('player_level/snapshot', { req: {} }, { node, nodeChildProcess });
  await run('fpr_start/initialize', {}, { node, nodeChildProcess });
  assert.equal(spawns, 0);
  assert.equal(replies[0][1].statusCode, 401);
  assert.equal(replies[1][1].statusCode, 409);
  await run('player_level/dispatch', {}, { node, nodeChildProcess });
  assert.equal(spawns, 1);
  assert.equal(replies[2].statusCode, 503);
});

test('CUP community level guard forwards only env-derived identity config to the child', async () => {
  const { EventEmitter } = await import('node:events');
  const inputs = [];
  const nodeChildProcess = { spawn() {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.stdin = new EventEmitter();
    child.kill = () => {};
    child.stdin.end = payload => inputs.push(JSON.parse(payload));
    return child;
  } };
  const env = { get: name => ({ CUP_API_BASE_URL: 'http://127.0.0.1:3000/api', CUP_LK_IDENTITY_TOKEN: 'server-only-token' })[name] ?? null };
  const msg = { req: { headers: { authorization: 'Bearer fixture' } }, payload: { member: { id: 'client-a' } } };
  await run('player_level/snapshot', msg, { node: { send() {}, done() {} }, nodeChildProcess, env,
    setTimeout: () => 0, clearTimeout: () => {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].operation, 'read');
  assert.deepEqual(inputs[0].clientIds, ['client-a']);
  assert.equal(inputs[0].authorization, 'Bearer fixture');
  assert.equal(inputs[0].cupIdentityApiBase, 'http://127.0.0.1:3000/api');
  assert.equal(inputs[0].cupIdentityIntegrationToken, 'server-only-token');
});

test('support requires authentication and hides private attachments from other readers', async () => {
  const file = name => 'support/fn_lk_support_' + name;
  const item = { mediaRef: 'media:test', mediaScope: 'private', url: 'media:test' };
  assert.equal((await run(file('legacy_text'), { payload: { attachments: [item] } }))[1].statusCode, 403);
  assert.equal((await run(file('photo_ingress'), {}))[1].statusCode, 401);
  const row = { attachments: [item], meta: { lkVerifiedPhoto: true }, connector: 'LK_WEB_MESSENGER',
    direction: 'INBOUND', senderRole: 'CLIENT', externalUserId: 'owner', externalChatId: 'lk:owner', phone: '42' };
  for (const id of ['owner', 'other']) {
    const msg = { payload: { messages: [row] }, req: { headers: { authorization: 'Bearer fixture' } } };
    const [verify] = await run(file('photo_history_gate'), msg);
    verify._verifiedCommunityActor = { id, phone: '42' };
    const response = await run(file('photo_history'), verify);
    assert.equal(response.payload.messages[0].attachments.length, id === 'owner' ? 1 : 0);
    assert.equal(response.headers['Cache-Control'], 'private, no-store');
    assert(!response._verifiedCommunityActor);
  }
});

test('CUP roster avoids private fields and distinguishes an absent rating from zero', async () => {
  const call = (step, msg) => run('tournament_participants/fn_' + step, msg);
  const [, lookup] = await call('build_client_request_v2', { payload: { client: { id: 'guest', phone: 'hidden' } } });
  assert(!('phone' in lookup.participant.client));
  const result = await call('attach_rating_v2', { participant: lookup.participant, payload: [] });
  assert.equal(result.payload.rating, null);
  assert.equal(result.payload.ratingSource, 'CUP_UNRATED');
  const [roster] = await call('cup_roster_normalize_v1', {
    statusCode: 200, payload: { participants: [{ id: 'guest', phone: 'hidden' }, { id: 'guest' }] },
  });
  assert.equal(roster.payload.length, 1);
  assert(!JSON.stringify(roster.payload).includes('hidden'));
  for (const name of ['lookup_request', 'viva_fallback_prepare', 'reconcile_payment']) {
    assert.equal((await call('cup_' + name + '_v1', {}))[1].statusCode, 400);
  }
  const [cup, fallback, error] = await call('cup_public_request_v1', { statusCode: 503, payload: {} });
  assert.equal(cup, null);
  assert.equal(fallback, null);
  assert.equal(error.statusCode, 502);
});
