import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Dispatcher, Inbox, mapUpdate } from './core.mjs';
import { createCupTicketReplies, cupTicketReplyKey } from './cup-ticket-replies.mjs';

const bot = '333';
const chat = '222';
const subject = '111';
const event = (mid, text, parent, user = subject) => ({
  update_type: 'message_created',
  message: {
    timestamp: Date.now(),
    sender: { user_id: user, is_bot: false },
    recipient: { chat_id: chat, user_id: bot, chat_type: 'dialog' },
    body: { mid, text },
    ...(parent && { link: { type: 'reply', message: { mid: parent } } }),
  },
});

function inboxFixture(t) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'max-cup-ticket-')));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return new Inbox(directory, { minFreeBytes: 0 });
}

function confirmContact(inbox) {
  const raw = {
    update_type: 'message_callback',
    message: { sender: { user_id: bot, is_bot: true }, recipient: { chat_id: chat, user_id: subject, chat_type: 'dialog' }, body: { mid: 'confirmed-prompt' } },
    callback: { callback_id: 'confirmed-callback', user: { user_id: subject, is_bot: false }, payload: 'cup2_' + randomUUID() },
  };
  const { key } = inbox.accept(raw, mapUpdate(raw, bot, true, true, true));
  const record = inbox.read(key);
  record.cupHandoffConfirmationDigest = randomBytes(32).toString('hex');
  record.phase = 'DELIVERED';
  inbox.write(record);
}

const accept = (inbox, raw) => inbox.accept(raw, mapUpdate(raw, bot, true, true, true)).key;

function bridge(overrides = {}) {
  return { receive: async () => 'stored', hasHint: () => false, hint: async () => {}, flush: async () => {}, ...overrides };
}

function dispatch(inbox, cupTickets, legacy, station) {
  return new Dispatcher(inbox, {
    cupTickets, station,
    ready: async () => true,
    post: async dto => {
      legacy.push(dto.externalMessageId);
      return { message: { id: randomUUID(), connector: 'MAX_BOT', direction: 'INBOUND', externalMessageId: dto.externalMessageId },
        client: { id: randomUUID() }, dialog: { id: randomUUID() } };
    },
    confirm: async () => true,
  });
}

test('only persisted confirmed chats use the ticket bridge; commands and other chat traffic stay on their routes', async t => {
  const inbox = inboxFixture(t);
  const old = accept(inbox, event('before', 'Before confirmation'));
  assert.equal(inbox.read(old).cupTicketMessage, undefined);
  confirmContact(inbox);
  const reopened = new Inbox(inbox.dir, { minFreeBytes: 0 });
  const quoted = accept(reopened, event('mid.quoted', 'Follow up', 'mid.staff'));
  const other = accept(reopened, event('other', 'Separate client', undefined, '114'));
  assert.equal(reopened.read(quoted).cupTicketMessage.parentId, 'mid.staff');
  assert.equal(reopened.read(other).cupTicketMessage, undefined);
  assert.equal(mapUpdate(event('station', '/station'), bot, true, true, true).stationAction.type, 'menu');
  assert.equal(mapUpdate(event('unsafe-mid', 'Malformed quote', 123), bot, true, true, true).cupTicketMessage.unsupported, true);
  const legacy = [];
  const received = [];
  const botDispatch = dispatch(reopened, bridge({
    receive: async message => { received.push(message); return 'stored'; },
  }), legacy);
  await botDispatch.tick();
  assert.deepEqual(legacy, ['before', 'other']);
  assert.deepEqual(received.map(message => [message.subject, message.chat, message.messageId, message.parentId]),
    [[subject, chat, 'mid.quoted', 'mid.staff']]);
  assert.equal(reopened.read(quoted).phase, 'DELIVERED');
});

test('an uncertain bridge response stays in custody and a definite unmatched result only uses legacy once', async t => {
  const inbox = inboxFixture(t);
  confirmContact(inbox);
  const pending = accept(inbox, event('pending', 'Pending ticket lookup'));
  const immediatelyLegacy = accept(inbox, event('legacy', 'Independent legacy chat', undefined, '115'));
  const legacy = [];
  await dispatch(inbox, bridge({ list: async () => { throw new DOMException('timeout', 'TimeoutError'); } }), legacy).tick();
  assert.equal(inbox.read(pending).phase, 'QUEUED');
  assert.equal(inbox.read(immediatelyLegacy).phase, 'DELIVERED');
  assert.equal(JSON.parse(fs.readFileSync(path.join(inbox.dir, pending + '.json'))).phase, 'REVIEW');
  const reopened = new Inbox(inbox.dir, { minFreeBytes: 0 });
  const record = reopened.read(pending);
  record.cupTicketRetryAt = 0;
  reopened.write(record);
  const calls = [];
  const worker = dispatch(reopened, bridge({
    list: async message => { calls.push(message.messageId); return { outcome: 'unmatched' }; },
  }), legacy);
  await worker.tick();
  await worker.tick();
  assert.deepEqual(calls, ['pending']);
  assert.deepEqual(legacy, ['legacy', 'pending']);
  assert.equal(reopened.read(pending).cupTicketOutcome, 'legacy');
});

test('an ambiguous provider send is recorded once and the service requires a separate key', async () => {
  const key = randomBytes(32).toString('base64url');
  const handoff = { verifiedDialog: async () => true, sendMessage: async () => { throw Error('provider lost response'); } };
  assert.equal(cupTicketReplyKey({}, handoff), undefined);
  assert.throws(() => cupTicketReplyKey({ cupStagingTicketReplies: { enabled: true, key }, stationBotToken: key }, handoff), /CONFIGURATION/);
  assert.throws(() => cupTicketReplyKey({ cupStagingTicketReplies: { enabled: true, key }, stationContactIngressToken: key }, handoff), /CONFIGURATION/);
  const claim = { id: randomUUID(), lease: randomUUID(), chat, subject, number: 'PDH-12', body: 'Staff reply' };
  const calls = [];
  const worker = createCupTicketReplies(key, handoff, async (url, init) => {
    const action = url.pathname.split('/').at(-1);
    assert.equal(url.origin, 'https://cup-replies-private.tsup.space:19445');
    assert.equal(init.headers['x-cup-max-reply-key'], key);
    assert.equal(init.redirect, 'error');
    calls.push([action, JSON.parse(init.body)]);
    return action === 'claim' && calls.length === 1 ? Response.json(claim) : new Response(null, { status: 204 });
  });
  await worker.flush(() => false);
  await worker.flush(() => false);
  assert.deepEqual(calls, [['claim', {}], ['finish', { id: claim.id, lease: claim.lease, outcome: 'ambiguous' }], ['claim', {}]]);
});

test('a lost CUP receipt response retries only the finish call with the same lease and provider ID', async () => {
  const claim = { id: randomUUID(), lease: randomUUID(), chat, subject, number: 'PDH-12', body: 'а'.repeat(4000) };
  const finishCalls = [];
  let sends = 0;
  const worker = createCupTicketReplies(randomBytes(32).toString('base64url'), {
    verifiedDialog: async () => true,
    sendMessage: async (_dialogue, { text }) => {
      sends++;
      assert.equal(text, claim.body);
      return 'mid.staff';
    },
  }, async (url, init) => {
    if (url.pathname.endsWith('/claim')) return Response.json(claim);
    finishCalls.push(JSON.parse(init.body));
    if (finishCalls.length === 1) throw Error('timeout');
    return new Response(null, { status: 204 });
  });
  await worker.flush(() => false);
  const expected = { id: claim.id, lease: claim.lease, outcome: 'delivered', providerId: 'mid.staff' };
  assert.deepEqual(finishCalls, [expected, expected]);
  assert.equal(sends, 1);
});

function recipientFixture(t, count = 1) {
  let inbox = inboxFixture(t);
  confirmContact(inbox);
  const items = Array.from({ length: count }, (_, i) =>
    ({ number: 'PDH-' + (i + 1), id: randomUUID(), status: 'OPEN', subject: 'Тема ' + i }));
  const shown = [], selected = [], legacy = [], requests = [];
  let worker;
  const station = { recipientStation: async () => true };
  const handoff = {
    verifiedDialog: async pair => pair.userId === subject && pair.chatId === chat,
    sendMessage: async (_, message) => {
      const mid = 'mid.' + shown.length;
      shown.push({ ...message, mid });
      return mid;
    },
  };
  const bridge = createCupTicketReplies(randomBytes(32).toString('base64url'), handoff, async (url, init) => {
    if (url.pathname.endsWith('/claim')) return new Response(null, { status: 204 });
    const data = JSON.parse(init.body);
    assert.equal(data.chat, chat);
    assert.equal(data.subject, subject);
    requests.push(data);
    const { route } = data;
    if (route?.page !== undefined) {
      const start = route.page * 5;
      return Response.json({ outcome: 'menu', tickets: items.slice(start, start + 5), more: items.length > start + 5 });
    }
    if (route?.checkId) return Response.json({ outcome: items.some(x => x.id === route.checkId) ? 'available' : 'unavailable' });
    if (route && !items.some(x => x.id === route.ticketId)) return Response.json({ outcome: 'unavailable' });
    selected.push(route ?? data);
    return Response.json({ outcome: 'stored' });
  });
  const reopen = () => {
    inbox = new Inbox(inbox.dir, { minFreeBytes: 0 });
    worker = dispatch(inbox, bridge, legacy, station);
  };
  reopen();
  const click = (match, message = shown.at(-1)) => {
    const option = message.attachments[0].payload.buttons.flat().find(b => b.text.includes(match));
    assert.ok(option, match);
    return {
      update_type: 'message_callback',
      message: { sender: { user_id: bot, is_bot: true }, recipient: { chat_id: chat, user_id: subject, chat_type: 'dialog' },
        body: { mid: message.mid } },
      callback: { timestamp: Date.now(), callback_id: randomUUID(), user: { user_id: subject, is_bot: false }, payload: option.payload },
    };
  };
  const send = async raw => {
    const key = accept(inbox, raw);
    for (let i = 0; i < 4; i++) await worker.tick();
    return inbox.read(key);
  };
  return { send, click, reopen, items, selected, legacy, shown, requests, station, bridge, handoff };
}

test('even one ticket requires choice, original text survives restart, duplicate clicks cannot redirect it', async t => {
  const f = recipientFixture(t);
  assert.equal((await f.send(event('first', 'Мой вопрос'))).phase, 'WAITING');
  assert.match(f.shown[0].text, /PDH-1 · Тема 0/);
  assert.deepEqual(f.selected, []);
  assert.deepEqual(f.legacy, []);
  const select = f.click('PDH-1');
  const stale = f.click('на станцию');
  f.reopen();
  await f.send(select);
  await f.send(select);
  await f.send(stale);
  assert.deepEqual(f.selected, [{ ticketId: f.items[0].id, messageId: 'first', text: 'Мой вопрос' }]);
  assert.deepEqual(f.legacy, []);
  assert.match(f.shown[1].text, /30 минут/);
  assert.match(f.shown.at(-1).text, /не действует/);
});

test('selection follows activity across restart for 30 minutes and changes without resending the previous text', async t => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  const f = recipientFixture(t, 2);
  await f.send(event('one', 'Первый'));
  await f.send(f.click('PDH-2'));
  const change = f.click('Сменить');
  t.mock.timers.tick(29 * 60_000);
  f.reopen();
  await f.send(event('two', 'Второй'));
  t.mock.timers.tick(29 * 60_000);
  await f.send(event('three', 'Третий'));
  assert.deepEqual(f.selected.map(x => x.ticketId), Array(3).fill(f.items[1].id));
  await f.send(change);
  await f.send(f.click('на станцию'));
  assert.deepEqual(f.legacy, []);
  await f.send(event('four', 'На станцию'));
  assert.deepEqual(f.legacy, ['four']);
  await f.send(event('direct', 'По обращению', 'mid.staff'));
  assert.equal(f.selected.at(-1).parentId, 'mid.staff');
  t.mock.timers.tick(30 * 60_000);
  assert.equal((await f.send(event('five', 'После паузы'))).phase, 'WAITING');
  assert.deepEqual(f.legacy, ['four']);
});

test('station selection sends saved text once, /recipient picks a ticket for future messages only', async t => {
  const f = recipientFixture(t);
  await f.send(event('pending', 'Администратору'));
  f.station.recipientStation = async () => null;
  await f.send(f.click('на станцию'));
  assert.match(f.shown.at(-1).text, /\/station/);
  assert.deepEqual(f.legacy, []);
  f.station.recipientStation = async () => true;
  await f.send(f.click('на станцию'));
  assert.deepEqual(f.legacy, ['pending']);
  f.reopen();
  await f.send(event('command', '/recipient'));
  await f.send(f.click('PDH-1'));
  assert.deepEqual(f.selected, []);
  await f.send(event('new', 'Новый вопрос'));
  assert.deepEqual(f.selected.map(x => x.messageId), ['new']);
  assert.deepEqual(f.legacy, ['pending']);
});

test('paged choices, stale and forged callbacks, closed ticket, cancellation, and no open tickets', async t => {
  const f = recipientFixture(t, 6);
  await f.send(event('first', 'Вопрос'));
  const wrong = f.click('PDH-1');
  wrong.callback.user.user_id = '112';
  assert.throws(() => mapUpdate(wrong, bot, true, true, true), /INVALID_RECIPIENT_CALLBACK/);
  const stale = f.click('на станцию');
  await f.send(f.click('Ещё'));
  assert.match(f.shown.at(-1).text, /PDH-6/);
  const closed = f.click('PDH-6');
  await f.send(stale);
  f.items.pop();
  await f.send(closed);
  assert.match(f.shown.at(-1).text, /недоступно/);
  await f.send(f.click('Отмена'));
  assert.deepEqual(f.selected, []);
  assert.deepEqual(f.legacy, []);
  f.items.length = 0;
  await f.send(event('plain', 'Без обращений'));
  assert.deepEqual(f.legacy, ['plain']);
});

test('a closed remembered ticket never silently forwards the text to a station or another ticket', async t => {
  const f = recipientFixture(t, 2);
  await f.send(event('one', 'Текст'));
  await f.send(f.click('PDH-1'));
  f.items.shift();
  assert.equal((await f.send(event('two', 'Ещё текст'))).phase, 'WAITING');
  assert.deepEqual(f.legacy, []);
  await f.send(f.click('PDH-2'));
  assert.deepEqual(f.selected.map(x => x.messageId), ['one', 'two']);
});

test('lost selected-ticket response pins the original target through retries, even when the ticket list changes', async t => {
  const f = recipientFixture(t, 2);
  const attempts = [];
  const original = f.bridge.select;
  f.bridge.select = async (m, id) => {
    attempts.push([m.messageId, id]);
    if (attempts.length === 1) throw Error('timeout');
    return original(m, id);
  };
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await f.send(event('one', 'Исходный текст'));
  await f.send(f.click('PDH-2'));
  f.items.reverse();
  f.reopen();
  t.mock.timers.tick(6000);
  await f.send(event('quote', 'Цитата', 'mid.staff'));
  assert.deepEqual(attempts, Array(2).fill(['one', f.items[0].id]));
  assert.deepEqual(f.legacy, []);
});

test('attachments, invalid quotes and long text never leak to station under a ticket preference', async t => {
  const f = recipientFixture(t);
  await f.send(event('one', 'Первый'));
  await f.send(f.click('PDH-1'));
  const photo = event('photo', '');
  photo.message.body.attachments = [{ type: 'image', payload: { url: 'https://example.test/photo' } }];
  for (const raw of [photo, event('bad', 'Текст', 123), event('long', 'а'.repeat(4001))]) {
    assert.equal((await f.send(raw)).phase, 'WAITING');
    assert.match(f.shown.at(-1).text, /4000/);
    assert.deepEqual(f.legacy, []);
    assert.equal(f.selected.length, 1);
  }
  await f.send(f.click('на станцию', f.shown[2]));
  assert.deepEqual(f.legacy, ['photo']);
});

test('expired menu and foreign chat cannot consume the held message', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const f = recipientFixture(t);
  await f.send(event('one', 'Текст'));
  const foreign = f.click('PDH-1');
  foreign.message.recipient.chat_id = '3333';
  assert.equal((await f.send(foreign)).phase, 'IGNORED');
  t.mock.timers.tick(30 * 60_000);
  await f.send(f.click('PDH-1'));
  assert.deepEqual(f.selected, []);
  assert.deepEqual(f.legacy, []);
  assert.match(f.shown.at(-1).text, /не действует/);
});

test('ticket subjects cannot inject lines or directional overrides into menu text or buttons', async t => {
  const f = recipientFixture(t);
  f.items[0].subject = 'Тема\nсообщения\u202e с\u0001текстом';
  await f.send(event('clean-title', 'Вопрос'));
  const prompt = f.shown[0];
  assert.ok(prompt.text.includes('PDH-1 · Тема сообщения  с текстом (Открыто)'));
  assert.equal(prompt.attachments[0].payload.buttons[1][0].text, 'PDH-1 · Тема сообщения  с текстом');
});
