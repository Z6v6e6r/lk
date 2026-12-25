import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { preparePatch } from '../prepare_max_outbox_receipts.mjs';
const require = createRequire(import.meta.url);
const register = require('../../node-red/max-outbox-adapter/max-outbox-send.js');
const { deliver } = register;
const command = () => ({ id: 'synthetic-command', meta: { maxOutboxProtocol: 'max-lease-v1' }, leaseToken: randomUUID(), text: 'synthetic text',
  targetExternalChatId: 'chat-fixture', leasedUntil: new Date(Date.now() + 60000).toISOString() });
const provider = (status, body, headers) => new Response(JSON.stringify(body), { status, headers });
const run = (file, msg) => new Function('msg', 'env', fs.readFileSync(file, 'utf8'))(msg, { get: () => null });

test('adapter package maps a CommonJS .js runtime to its sibling editor template', () => {
  const root = new URL('../../node-red/max-outbox-adapter/', import.meta.url);
  const manifest = JSON.parse(fs.readFileSync(new URL('package.json', root), 'utf8'));
  const runtime = manifest['node-red'].nodes['max-outbox-send'];
  assert.equal(manifest.type, 'commonjs');
  assert.equal(runtime, 'max-outbox-send.js');
  assert.equal(typeof register, 'function');
  const template = fs.readFileSync(new URL(runtime.replace(/\.js$/, '.html'), root), 'utf8');
  assert.match(template, /data-template-name=["']max-outbox-send/);
  assert.equal(fs.existsSync(new URL('max-outbox-send.cjs', root)), false);
});

test('one provider accepted response produces only ACK receipt; no body/target/token export', async () => {
  const c = command(); let calls = 0;
  const result = await deliver(c, 'synthetic-private-token', { fetchImpl: async (url, options) => {
    calls++; assert.equal(url.origin, 'https://platform-api2.max.ru');
    assert.equal(url.pathname, '/messages'); assert.equal(url.searchParams.get('chat_id'), 'chat-fixture');
    assert.equal(options.redirect, 'error'); assert.equal(options.headers.Authorization, 'synthetic-private-token');
    return provider(200, { message: { body: { mid: 'private-provider-id', text: c.text } } });
  } });
  assert.equal(calls, 1);
  assert.deepEqual(result, { id: c.id, leaseToken: c.leaseToken, kind: 'ack' });
});

test('403 preserves status and allowlisted code without provider message/body/headers', async () => {
  let calls = 0; const c = command();
  const result = await deliver(c, 'token', { fetchImpl: async () => { calls++; return provider(403, { code: 'bot.blocked', message: 'private-description', recipient: 'private-recipient' }); } });
  assert.equal(calls, 1); assert.deepEqual(result.failure, { status: 403, code: 'bot.blocked' });
  assert.ok(!JSON.stringify(result).includes('private-'));
  assert.equal(result.kind, 'fail');
});

test('unallowlisted provider code and broken body never escape; status is retained', async () => {
  const unknown = await deliver(command(), 'token', { fetchImpl: async () => provider(403, { code: 'private description' }) });
  assert.equal(unknown.failure.code, 'unclassified');
  const broken = await deliver(command(), 'token', { fetchImpl: async () => new Response('not json', { status: 403 }) });
  assert.equal(broken.failure.status, 403);
  const large = await deliver(command(), 'token', { fetchImpl: async () => new Response('x'.repeat(65537), { status: 200 }) });
  assert.equal(large.kind, 'fail'); assert.equal(large.failure.status, null);
  const invalid = await deliver(command(), 'token', { fetchImpl: async () => provider(200, {}) });
  assert.equal(invalid.kind, 'fail');
});

test('429 has bounded Retry-After; transport error/5xx create failure only once', async () => {
  const result = await deliver(command(), 'token', { fetchImpl: async () => provider(429, {}, { 'retry-after': '99999999999999999999' }) });
  assert.equal(result.retryAfterSeconds, 300);
  for (const fetchImpl of [async () => { throw Error('private stack'); }, async () => provider(503, {})]) {
    const failed = await deliver(command(), 'token', { fetchImpl });
    assert.equal(failed.kind, 'fail'); assert.ok(!JSON.stringify(failed).includes('private'));
  }
});

test('timeout aborts transport and late provider completion cannot emit ACK', async () => {
  let calls = 0;
  const failed = await deliver(command(), 'token', { timeoutMs: 5, fetchImpl: async (_url, options) => {
    calls++;
    return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(Error('synthetic abort')), { once: true }));
  } });
  assert.equal(calls, 1); assert.equal(failed.kind, 'fail'); assert.equal(failed.failure.status, null);
  const late = await deliver(command(), 'token', { timeoutMs: 1, fetchImpl: async () => {
    await new Promise(r => setTimeout(r, 10)); return provider(200, { message: { body: { mid: 'late' } } });
  } });
  assert.equal(late.kind, 'fail');
});

test('invalid text/target/attachment/near-expiry and legacy lease make no provider call', async () => {
  for (const changed of [{ text: '' }, { targetExternalChatId: null }, { attachments: [{}] },
    { leasedUntil: new Date(0).toISOString() }, { leaseToken: undefined }]) {
    const result = await deliver({ ...command(), ...changed }, 'token', { fetchImpl: async () => { assert.fail('No external call allowed'); } });
    assert.ok(result === null || result.kind === 'fail');
  }
});

test('user fallback uses user_id, never chat_id', async () => {
  await deliver({ ...command(), targetExternalChatId: undefined, targetExternalUserId: 'user-fixture' }, 'token', { fetchImpl: async url => {
    assert.equal(url.searchParams.get('user_id'), 'user-fixture'); assert.equal(url.searchParams.has('chat_id'), false);
    return provider(200, { message: { body: { mid: 'ok' } } });
  } });
});

test('dispatch and receipt preparation preserve fencing and drop private send context', async () => {
  const c = command();
  const dispatched = run('scripts/nodered_max_nodes/fn_max_outbox_dispatch_prepare.js', { payload: c });
  assert.deepEqual(dispatched[0], { supportOutbox: c });
  for (const receipt of [{ id: c.id, leaseToken: c.leaseToken, kind: 'ack' },
    { id: c.id, leaseToken: c.leaseToken, kind: 'fail', failure: { status: 403, code: 'unclassified' } }]) {
    const result = run('scripts/nodered_max_nodes/fn_max_outbox_receipt_prepare.js', { maxOutboxReceipt: receipt, chatId: 'private-chat', payload: 'private-text' });
    assert.equal(result.payload.leaseToken, c.leaseToken);
    assert.equal(result.requestTimeout, 7000);
    assert.equal(result.followRedirects, false);
    assert.ok(result.url.endsWith('/' + receipt.kind)); assert.equal(result.chatId, undefined);
    assert.ok(!JSON.stringify(result).includes('private-'));
  }
  const pull = run('scripts/nodered_max_nodes/fn_max_outbox_pull_prepare.js', {});
  assert.equal(new URL(pull.url).searchParams.get('receiptProtocol'), 'max-lease-v1');
});

function fixture(dispatchFixture = 'dispatch-before.function.txt') {
  const dispatch = fs.readFileSync('scripts/tests/fixtures/max-outbox/' + dispatchFixture, 'utf8');
  const pull = fs.readFileSync('scripts/tests/fixtures/max-outbox/pull-before.function.txt', 'utf8');
  return [
    ['47c460de0db646e6','f64e5818bc8d7aa6','41be3d2c95b57295','MAX_ACADEMY_BOT','99db28109ee6a1f7','55b05444842e7b84'],
    ['0006d5707259bc5b','466e8a3ac76c2fab','2e547e998eee631f','MAX_BOT','913584cf84dbb460','a5d5eca27e9e56da']
  ].flatMap(([a,b,c,connector,z,bot]) => [{ id:a,type:'function',z,func:dispatch,wires:[[b],['diagnostic']] },
    { id:b,type:'maxbot-send',z,bot,x:0,y:0,wires:[['legacy-ack']] },
    { id:c,type:'function',z,func:pull.replace('connector=MAX_BOT',`connector=${connector}`),wires:[['unchanged']] }]).concat([
    { id:'55b05444842e7b84',type:'maxbot-config' },
    { id:'a5d5eca27e9e56da',type:'maxbot-config' }
  ]);
}
test('scoped patch builds both connector chains, changes no legacy sender and fails closed on drift', () => {
  const original = fixture(), before = structuredClone(original);
  const patch = preparePatch(original);
  assert.deepEqual(original, before);
  assert.equal(patch.length, 12);
  assert.equal(patch.some(n => n.type === 'maxbot-send'), false);
  assert.equal(patch.filter(n => n.type === 'max-outbox-send').length, 2);
  for (const [pullId,dispatchId,connector,botId] of [
    ['41be3d2c95b57295','47c460de0db646e6','MAX_ACADEMY_BOT','55b05444842e7b84'],
    ['2e547e998eee631f','0006d5707259bc5b','MAX_BOT','a5d5eca27e9e56da']
  ]) {
    const pulled=new Function('msg','env',patch.find(n=>n.id===pullId).func)({}, { get:()=>null });
    assert.equal(new URL(pulled.url).searchParams.get('connector'),connector);
    const dispatch=patch.find(n=>n.id===dispatchId),sender=patch.find(n=>n.id===dispatch.wires[0][0]);
    assert.equal(sender.type,'max-outbox-send');
    assert.equal(sender.bot,botId);
    assert.equal(sender.z,original.find(n=>n.id===pullId).z);
  }
  assert.ok(patch.filter(n => n.type === 'http request').every(n => n.wires[0][0].startsWith('max_outbox_fenced_result_')));
  const drift = fixture(); drift[0].func += '\n// unexpected drift';
  assert.throws(() => preparePatch(drift), /PREIMAGE/);
  const wired = fixture(); wired[0].wires[0] = ['other-sender'];
  assert.throws(() => preparePatch(wired), /PREIMAGE/);
  const extra = fixture(); extra[0].wires[0].push('legacy-second-sender');
  assert.throws(() => preparePatch(extra), /PREIMAGE/);
  const missingBot = fixture().filter(n => n.id !== '55b05444842e7b84');
  assert.throws(() => preparePatch(missingBot), /PREIMAGE/);
  const wrongBot = fixture(); wrongBot.find(n => n.id === '55b05444842e7b84').type = 'unrelated-config';
  assert.throws(() => preparePatch(wrongBot), /PREIMAGE/);
  assert.throws(() => preparePatch([...original, original[0]]), /IDS/);
  assert.throws(() => preparePatch([...original, ...patch.filter(n => !original.some(o => o.id === n.id))]), /ALREADY_PATCHED/);
});

test('queue ownership cannot be swapped across valid pull code, bot references or flow IDs', () => {
  const swappedPulls=fixture();
  const academy=swappedPulls.find(n=>n.id==='41be3d2c95b57295'),main=swappedPulls.find(n=>n.id==='2e547e998eee631f');
  [academy.func,main.func]=[main.func,academy.func];
  assert.throws(()=>preparePatch(swappedPulls),/PREIMAGE/);
  const swappedBots=fixture();
  const first=swappedBots.find(n=>n.id==='f64e5818bc8d7aa6'),second=swappedBots.find(n=>n.id==='466e8a3ac76c2fab');
  [first.bot,second.bot]=[second.bot,first.bot];
  assert.throws(()=>preparePatch(swappedBots),/PREIMAGE/);
  const movedTogether=fixture();
  for(const n of movedTogether)if(n.z==='99db28109ee6a1f7')n.z='unexpected-flow';
  assert.throws(()=>preparePatch(movedTogether),/PREIMAGE/);
});

test('scoped patch accepts the exact diagnostic preimage and rejects changed observed code', () => {
  const original = fixture('dispatch-observed-before.function.txt');
  const before = structuredClone(original);
  const patch = preparePatch(original);
  assert.equal(patch.length, 12);
  assert.deepEqual(original, before);
  original[0].func += '\n// unknown observer drift';
  assert.throws(() => preparePatch(original), /PREIMAGE/);
});

test('fenced dispatch preserves safe diagnostics without exporting send fields or depending on the observer', () => {
  const c = { ...command(), connector: 'MAX_BOT', attempts: 1 };
  const fields = [];
  const source = fs.readFileSync('scripts/nodered_max_nodes/fn_max_outbox_dispatch_prepare.js', 'utf8');
  const execute = global => new Function('msg', 'env', 'global', source)({ payload: c }, {}, global);
  assert.deepEqual(execute({ get: () => ({ bindMax() {}, observe(_msg, _stage, safe) { fields.push(safe); } }) }), [{ supportOutbox: c }, null]);
  assert.equal(fields.length, 1);
  assert.equal(fields[0].executionObserved, false);
  assert.equal(fields[0].leasePresent, true);
  assert.ok(!JSON.stringify(fields).includes(c.text));
  assert.ok(!JSON.stringify(fields).includes(c.targetExternalChatId));
  assert.deepEqual(execute({ get() { throw Error('synthetic observer failure'); } }), [{ supportOutbox: c }, null]);
});

test('registered runtime node emits receipt only and completes handler on failure', async () => {
  let Type, handler, complete = 0, sent;
  const RED = { nodes: { registerType: (name, fn) => { if (name === 'max-outbox-send') Type = fn; }, getNode: () => null,
    createNode: node => { node.on = (event, fn) => { if (event === 'input') handler = fn; }; node.warn = () => {}; } } };
  register(RED); new Type({ bot: 'synthetic' });
  await handler({ supportOutbox: command(), payload: 'private' }, value => { sent = value; }, () => { complete++; });
  assert.equal(complete, 1); assert.equal(sent.maxOutboxReceipt.kind, 'fail');
  assert.deepEqual(Object.keys(sent), ['maxOutboxReceipt', 'maxOutboxLeaseUntil']);
});


test('node lifecycle deduplicates same lease and close aborts without success receipt', async () => {
  const original = globalThis.fetch;
  let calls = 0, Type, providerStarted; const started = new Promise(resolve => { providerStarted = resolve; }); const handlers = new Map(); const warnings = [];
  const RED = { nodes: { registerType: (name, fn) => { if (name === 'max-outbox-send') Type = fn; }, getNode: () => ({ token: 'synthetic-token' }),
    createNode: node => { node.on = (event, fn) => handlers.set(event, fn); node.warn = x => warnings.push(x); } } };
  try {
    globalThis.fetch = async (_url, options) => {
      calls++; providerStarted();
      return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(Error('abort')), { once: true }));
    };
    register(RED); new Type({ bot: 'synthetic' });
    const msg = { supportOutbox: command() }, outputs = []; let completed = 0;
    const one = handlers.get('input')(msg, x => outputs.push(x), () => completed++);
    const duplicate = handlers.get('input')(msg, x => outputs.push(x), () => completed++);
    await started; // Close an actual in-flight attempt, rather than a queued scheduler item.
    handlers.get('close')();
    await Promise.all([one, duplicate]);
    assert.equal(calls, 1); assert.equal(completed, 2);
    assert.ok(outputs.every(x => x.maxOutboxReceipt.kind === 'fail'));
    assert.ok(outputs.every(x => !JSON.stringify(x).includes('synthetic-token')));
    await handlers.get('input')(msg, () => assert.fail('No send after close'), () => completed++);
    assert.equal(calls, 1); assert.equal(completed, 3);
  } finally { globalThis.fetch = original; }
});

test('receipt output failure completes handler without repeating provider send', async () => {
  const original = globalThis.fetch;
  let Type, input, calls = 0, completed = 0; const warnings = [];
  const RED = { nodes: { registerType: (name, fn) => { if (name === 'max-outbox-send') Type = fn; }, getNode: () => ({ token: 'synthetic' }),
    createNode: node => { node.on = (event, fn) => { if (event === 'input') input = fn; }; node.warn = x => warnings.push(x); } } };
  try {
    globalThis.fetch = async () => { calls++; return provider(200, { message: { body: { mid: 'accepted' } } }); };
    register(RED); new Type({ bot: 'synthetic' });
    const msg = { supportOutbox: command() };
    await input(msg, () => { throw Error('private output failure'); }, () => completed++);
    const outputs = [];
    await input(msg, x => outputs.push(x), () => completed++);
    assert.equal(calls, 1); assert.equal(completed, 2);
    assert.equal(outputs[0].maxOutboxReceipt.kind, 'ack');
    assert.deepEqual(warnings, ['MAX_OUTBOX_RECEIPT_OUTPUT_FAILED']);
  } finally { globalThis.fetch = original; }
});

test('observed MAX permanent refusal codes survive as safe receipts with one transport call', async () => {
  for (const [status, code] of [[403, 'dialog.suspended'], [404, 'chat.not.found']]) {
    let calls = 0;
    const result = await deliver(command(), 'synthetic-token', { fetchImpl: async () => {
      calls++;
      return provider(status, { code, message: 'private-provider-description', recipient: 'private-recipient' });
    } });
    assert.equal(calls, 1);
    assert.equal(result.kind, 'fail');
    assert.deepEqual(result.failure, { status, code });
    assert.ok(!JSON.stringify(result).includes('private-'));
  }
});


test('sender capacity emits proven local deferral and completed cache expires with lease, not ten minutes', async () => {
  let Type; const handlers = {}, outputs = [];
  const RED = { nodes: { registerType: (name, fn) => { if (name === 'max-outbox-send') Type = fn; }, getNode: () => ({ token: 'synthetic-only' }),
    createNode: node => { node.on = (event, fn) => { handlers[event] = fn; }; node.warn = () => {}; } } };
  delete require.cache[require.resolve('../../node-red/max-outbox-adapter/max-outbox-send.js')];
  const freshRegister = require('../../node-red/max-outbox-adapter/max-outbox-send.js');
  freshRegister(RED); new Type({});
  const savedFetch = globalThis.fetch, savedNow = Date.now; let at = savedNow(), calls = 0;
  Date.now = () => at;
  globalThis.fetch = async () => { calls++; return provider(200, { message: { body: { mid: 'synthetic' } } }); };
  try {
    for (let i = 0; i < 1000; i++) await handlers.input({ supportOutbox: { ...command(), targetExternalChatId: 'synthetic-capacity-' + i } }, v => outputs.push(v), () => {});
    assert.equal(calls, 1000);
    const refused = { ...command(), targetExternalChatId: 'synthetic-over-capacity', leasedUntil: new Date(at + 90000).toISOString() };
    await handlers.input({ supportOutbox: refused }, v => outputs.push(v), () => {});
    assert.equal(calls, 1000); assert.equal(outputs.at(-1).maxOutboxReceipt.failure.code, 'local_deferred');
    at += 61000;
    // CUP may have accepted the deferral and issued a new token. This still-valid
    // old token must never reach the provider after completed cache entries expire.
    await handlers.input({ supportOutbox: refused }, v => outputs.push(v), () => {});
    assert.equal(calls, 1000); assert.equal(outputs.at(-1).maxOutboxReceipt.failure.code, 'local_deferred');
    await handlers.input({ supportOutbox: { ...command(), targetExternalChatId: 'synthetic-capacity-0' } }, v => outputs.push(v), () => {});
    assert.equal(calls, 1001); assert.equal(outputs.at(-1).maxOutboxReceipt.kind, 'ack');
    handlers.close();
  } finally { globalThis.fetch = savedFetch; Date.now = savedNow; }
});

test('archive/hold presence and untagged legacy commands never reach provider', async () => {
  for (const meta of [undefined, { maxOutboxProtocol: 'max-lease-v1', legacyMaxArchive: null },
    { maxOutboxProtocol: 'max-lease-v1', legacyMaxRestartCustody: null }]) {
    assert.equal(await deliver({ ...command(), meta }, 'synthetic', { fetchImpl: () => assert.fail('No provider call') }), null);
  }
});

test('both ACK paths preserve only the leased provider ID for correlated replies', async () => {
  const c = { ...command(), supportMessageId: randomUUID() };
  const payload = { message: { body: { mid: 'mid.123', text: 'not in receipt' } } };
  const receipt = await deliver(c, 'synthetic-only', { fetchImpl: async () => provider(200, payload) });
  assert.deepEqual(receipt, { id: c.id, kind: 'ack', leaseToken: c.leaseToken, providerMessageId: 'mid.123' });
  assert.deepEqual(run('scripts/nodered_max_nodes/fn_max_outbox_receipt_prepare.js',
    { maxOutboxReceipt: receipt }).payload, { leaseToken: c.leaseToken, providerMessageId: 'mid.123' });
  const legacyLeaseId = randomUUID();
  const ack = (command, data) => run('scripts/nodered_max_nodes/fn_max_outbox_ack_prepare.js',
    { supportOutbox: command, payload: data }).payload;
  const legacy = { ...c, meta: { legacyMaxLeaseId: legacyLeaseId } };
  assert.deepEqual(ack(legacy, payload), { legacyLeaseId, providerMessageId: 'mid.123' });
  assert.deepEqual(ack({ ...legacy, supportMessageId: undefined }, payload), {});
  for (const mid of ['invalid id', '..', '']) assert.deepEqual(ack(legacy, { message: { body: { mid } } }), {});
});

test('LK history strips provider and mutation internals and redacts deleted data', () => {
  const record = { createdAt: '2025-01-01T00:00:00Z', changeLog: ['private'], changeState: 'UNKNOWN',
    providerMessageId: 'private', changeAttempt: { digest: 'private' }, deliveryConfirmed: true, webOutboxBound: true, text: 'updated' };
  const [response] = run('scripts/nodered_support_nodes/fn_support_dialog_messages_response.js', {
    payload: [record, { ...record, deletedAt: record.createdAt, text: 'private', textPreview: 'private',
      attachments: ['private'], meta: { note: 'private' } }] });
  assert.doesNotMatch(JSON.stringify(response.payload), /private|changeState|deliveryConfirmed|webOutboxBound/);
  assert.deepEqual(response.payload.messages.map(m => m.text), ['updated', 'Сообщение удалено']);
});

test('offline legacy candidate changes two ACK functions and LK history only, fails closed on route drift', async () => {
  const { prepareSupportMessageChanges } = await import('../prepare_support_message_changes.mjs');
  const { MAX_OUTBOX_RESUME_TOPOLOGY: routes, nodeSha256, sha256 } = await import('../nodered_max_outbox_resume.mjs');
  const { SUPPORT_PHOTO_PREIMAGE_IDS: ids } = await import('../prepare_support_photos.mjs');
  const flow = routes.flatMap(r => [
    { id: r.newSender, z: r.tab, bot: r.bot, type: 'max-legacy-outbox-send', wires: [[r.ack]] },
    { id: r.ack, z: r.tab, type: 'function', func: 'return msg', outputs: 1, wires: [['http']] }
  ]).concat([{ id: ids[1], type: 'function', outputs: 2, func: 'return [msg,msg]', wires: [['support_photo_resolve'], []] },
    { id: 'support_photo_resolve', type: 'function', func: 'return msg' }]);
  const pins = () => ({ flowSha256: sha256(JSON.stringify(flow)), nodes: Object.fromEntries(flow.map(n => [n.id, nodeSha256(n)])) });
  const result = prepareSupportMessageChanges(JSON.stringify(flow), pins());
  assert.deepEqual(result.changedIds, [routes[0].ack, routes[1].ack, ids[1]]);
  const next = JSON.parse(result.candidate);
  for (const [i, node] of next.entries()) {
    if (result.changedIds.includes(node.id)) {
      assert.match(node.func, /providerMessageId/);
      node.func = flow[i].func;
    }
  }
  assert.deepEqual(next, flow);
  const history = flow.find(n => n.id === ids[1]);
  const [gate, auth, filter] = ['gate','auth','filter'].map(id => 'lk-admin-support-photo-v1-history-' + id);
  const resolver = 'support_photo_resolve';
  history.wires = [[gate], ['support_photo_debug']];
  flow.push({ id: 'ca7984daa2fe8824', type: 'debug', active: false },
    { id: 'support_photo_debug', type: 'function', outputs: 1, wires: [['ca7984daa2fe8824']] },
    { id: 'lk-admin-support-photo-profile-v1', type: 'subflow' });
  flow.push({ id: gate, type: 'function', outputs: 2, wires: [[auth], [filter]] },
    { id: auth, type: 'subflow:lk-admin-support-photo-profile-v1', wires: [[filter]] },
    { id: filter, type: 'function', outputs: 1, wires: [[resolver]] });
  const guarded = prepareSupportMessageChanges(JSON.stringify(flow), pins());
  assert.deepEqual(guarded.changedIds, result.changedIds);
  assert.deepEqual(JSON.parse(guarded.candidate).slice(-3), flow.slice(-3));
  assert.deepEqual(JSON.parse(guarded.candidate).find(n => n.id === ids[1]).wires, history.wires);
  for (const id of [gate, auth, filter]) {
    const incomplete = pins();
    delete incomplete.nodes[id];
    assert.throws(() => prepareSupportMessageChanges(JSON.stringify(flow), incomplete), /HISTORY_PREIMAGE_DRIFT/);
  }
  for (const [id, index] of [[ids[1],0], [ids[1],1], ['support_photo_debug',0], [gate,0], [gate,1], [auth,0]]) {
    const node = flow.find(n => n.id === id);
    const original = node.wires[index];
    node.wires[index] = [resolver];
    assert.throws(() => prepareSupportMessageChanges(JSON.stringify(flow), pins()), /HISTORY_ROUTE_DRIFT/);
    node.wires[index] = original;
  }
  const stale = pins();
  flow[1].func = 'modified';
  assert.throws(() => prepareSupportMessageChanges(JSON.stringify(flow), stale), /PREIMAGE_DRIFT/);
  flow[0].bot = routes[1].bot;
  assert.throws(() => prepareSupportMessageChanges(JSON.stringify(flow), pins()), /ROUTE_DRIFT/);
});
