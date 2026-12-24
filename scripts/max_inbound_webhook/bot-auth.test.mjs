import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Inbox } from './core.mjs';
import { createBotAuthForwarder, createIngress } from './server.mjs';

const secret = 'a'.repeat(64);
const token = 'b'.repeat(40);
const botStarted = payload => ({ update_type: 'bot_started', timestamp: 1794654000000,
  chat_id: 222, payload, user: { user_id: 111, is_bot: false, first_name: 'Synthetic' } });
const message = mid => ({ update_type: 'message_created', timestamp: 1794654000000,
  message: { timestamp: 1794654000000, sender: { user_id: 111, is_bot: false, first_name: 'Synthetic' },
    recipient: { chat_id: 222, user_id: 333, chat_type: 'dialog' }, body: { mid, text: 'synthetic incoming' } } });
function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'max-botauth-test-')));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return new Inbox(dir, { minFreeBytes: 0 });
}
function request(port, body, apiSecret = secret) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/webhook', method: 'POST',
      headers: { 'content-type': 'application/json', 'x-max-bot-api-secret': apiSecret } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}
async function listen(t, options) {
  const server = createIngress({ secret, botId: '333', ...options });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return server.address().port;
}

test('bot_started and message_created reach bot-auth before support admission', async t => {
  const inbox = fixture(t); const seen = [];
  const port = await listen(t, { inbox, botAuth: async raw => { seen.push(raw); return true; } });
  const started = botStarted('auth_synthetic_presence');
  const first = await request(port, started);
  assert.equal(first.status, 200);
  assert.deepEqual(JSON.parse(first.body), { ok: true, accepted: true, handled: true });
  assert.deepEqual(seen, [started]); assert.equal(inbox.counts().records, 0);
  const msg = message('synthetic-contact');
  assert.equal((await request(port, msg)).status, 200);
  assert.equal(seen.length, 2); assert.deepEqual(seen[1], msg); assert.equal(inbox.counts().records, 0);
});
test('handled=false falls through to the durable support inbox unchanged', async t => {
  const inbox = fixture(t); let calls = 0;
  const port = await listen(t, { inbox, botAuth: async () => { calls++; return false; } });
  const raw = message('synthetic-fallthrough');
  assert.equal((await request(port, raw)).status, 200);
  assert.equal(calls, 1); assert.equal(inbox.counts().QUEUED, 1);
});
test('bot-auth failure fails closed with 503 and does not admit support data', async t => {
  const inbox = fixture(t);
  const port = await listen(t, { inbox, botAuth: async () => { throw Error('synthetic upstream timeout'); } });
  const result = await request(port, message('synthetic-failed-auth'));
  assert.equal(result.status, 503);
  assert.equal(JSON.parse(result.body).code, 'BOT_AUTH_UNAVAILABLE');
  assert.equal(inbox.counts().records, 0);
});
test('unauthorized updates are rejected before bot-auth and inbox admission', async t => {
  const inbox = fixture(t); let calls = 0;
  const port = await listen(t, { inbox, botAuth: async () => { calls++; return true; } });
  const result = await request(port, message('synthetic-unauthorized'), 'c'.repeat(64));
  assert.equal(result.status, 401); assert.equal(calls, 0); assert.equal(inbox.counts().records, 0);
});
test('bot-auth forwarding allows the bounded CUP presence+reply latency', async () => {
  let timeoutMs;
  const forward = createBotAuthForwarder({ url: 'http://127.0.0.1:3000/api/integrations/bot-auth/max/update', token },
    async (_url, _init, _statuses, ms) => { timeoutMs = ms; return { handled: false }; });
  assert.equal(await forward(botStarted('auth_synthetic_timeout')), false);
  assert.equal(timeoutMs, 20_000);
});
test('only bot_started/message_created are forwarded; other updates keep existing validation', async t => {
  const inbox = fixture(t); let calls = 0;
  const port = await listen(t, { inbox, botAuth: async () => { calls++; return false; } });
  assert.equal((await request(port, { update_type: 'bot_stopped' })).status, 400);
  assert.equal(calls, 0); assert.equal(inbox.counts().records, 0);
});
test('bot-auth forwarding validates loopback endpoint, token and boolean contract', async t => {
  assert.throws(() => createBotAuthForwarder({ url: 'https://example.test/api/integrations/bot-auth/max/update', token }), /BOT_AUTH_CONFIGURATION/);
  assert.throws(() => createBotAuthForwarder({ url: 'http://127.0.0.1:3000/wrong', token }), /BOT_AUTH_CONFIGURATION/);
  assert.throws(() => createBotAuthForwarder({ url: 'http://127.0.0.1:3000/api/integrations/bot-auth/max/update', token: 'short' }), /BOT_AUTH_CONFIGURATION/);
  let received;
  const target = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    received = { url: req.url, token: req.headers['x-bot-auth-token'], body: JSON.parse(Buffer.concat(chunks).toString()) };
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ handled: true }));
  });
  await new Promise(resolve => target.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => target.close(resolve)));
  const raw = botStarted('auth_synthetic_contract');
  const forward = createBotAuthForwarder({ url: `http://127.0.0.1:${target.address().port}/api/integrations/bot-auth/max/update`, token });
  assert.equal(await forward(raw), true);
  assert.deepEqual(received, { url: '/api/integrations/bot-auth/max/update', token, body: raw });
  const bad = http.createServer((req, res) => { req.resume(); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ handled: 'yes' })); });
  await new Promise(resolve => bad.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => bad.close(resolve)));
  const invalid = createBotAuthForwarder({ url: `http://127.0.0.1:${bad.address().port}/api/integrations/bot-auth/max/update`, token });
  await assert.rejects(invalid(raw), /BOT_AUTH_RESPONSE/);
});
