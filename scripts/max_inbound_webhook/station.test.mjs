import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import { Inbox, Dispatcher, mapUpdate, stationButtons } from './core.mjs';
import { createIngress, createStationService, persistenceConfirmer, validateStationContactConfiguration } from './server.mjs';

const botId = '333';
const secret = 'a'.repeat(64);
const timestamp = 1794654000000;
const command = (mid = 'fixture-station-command') => ({
  update_type: 'message_created', timestamp,
  message: { sender: { user_id: 111, is_bot: false },
    recipient: { chat_id: 222, user_id: 333, chat_type: 'dialog' }, body: { mid, text: '/station' } },
});
const callback = (callbackId = 'fixture-click', payload = 'station:tereh') => ({
  update_type: 'message_callback', timestamp,
  callback: { timestamp, callback_id: callbackId, payload, user: { user_id: 111, is_bot: false } },
  message: { sender: { user_id: 333, is_bot: true },
    recipient: { chat_id: 222, user_id: 111, chat_type: 'dialog' }, body: { mid: 'fixture-bot-menu' } },
});

function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'max-station-test-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return new Inbox(dir, { minFreeBytes: 0 });
}

const contactToken = 'fixture-bot-credential';
const fixturePhone = '70000000001';
function contact() {
  const raw = command('fixture-contact');
  const card = `BEGIN:VCARD\r\nVERSION:3.0\r\nTEL;TYPE=cell:+${fixturePhone}\r\nFN:Fixture Contact\r\nEND:VCARD\r\n`;
  raw.message.body.text = '';
  raw.message.body.attachments = [{
    type: 'contact',
    payload: {
      vcf_info: card.replaceAll('\r\n', '\\r\\n'),
      hash: createHmac('sha256', contactToken).update(card).digest('hex'),
      max_info: { user_id: 111, is_bot: false }
    }
  }];
  return raw;
}

test('only a directly shared signed contact for the exact sender becomes a station contact', () => {
  const mapContact = raw => mapUpdate(raw, botId, true, true, true, contactToken);
  const raw = contact();
  assert.equal(mapContact(raw).stationContact.phone, fixturePhone);
  assert.equal(mapContact(raw).stationContact.externalChatId, '222');
  assert.equal(mapContact(raw).cupTicketMessage, undefined);
  assert.equal(mapUpdate(raw, botId, true).stationContact, undefined);
  const withoutContactOwner = contact();
  delete withoutContactOwner.message.body.attachments[0].payload.max_info;
  assert.equal(mapContact(withoutContactOwner).stationContact.phone, fixturePhone);

  for (const change of [
    ({ payload }) => { delete payload.hash; },
    ({ payload }) => { payload.vcf_info = payload.vcf_info.replace(fixturePhone, '70000000002'); },
    ({ payload }) => { payload.max_info.user_id = 555; },
    (_, message) => { message.link = { type: 'forward' }; },
    (attachment, message) => { message.body.attachments.push(attachment); },
  ]) {
    const invalid = contact();
    change(invalid.message.body.attachments[0], invalid.message);
    const { ignored, stationContact, contactReceipt } = mapContact(invalid);
    assert.equal(ignored, 'UNVERIFIED_MAX_CONTACT');
    assert.equal(stationContact, undefined);
    assert.ok(contactReceipt.eventDigest);
  }
});

test('contact opens the stations only after durable confirmation, survives restart and erases queued phone', async t => {
  const inbox = fixture(t);
  const raw = contact();
  const mapped = mapUpdate(raw, botId, true, true, true, contactToken);
  inbox.accept(raw, mapped);
  const filename = path.join(inbox.dir, mapped.key + '.json');
  assert.equal(JSON.parse(fs.readFileSync(filename)).phase, 'REVIEW', 'old receiver will not dispatch the contact');
  assert.doesNotMatch(fs.readFileSync(filename, 'utf8'), /VCARD|Fixture Contact/);
  const calls = [];
  const station = {
    contactEnabled: true,
    async saveContact(action) { calls.push('save'); assert.equal(action.phone, fixturePhone); return { clientId: 'fixture' }; },
    async confirmContact(action, result) { calls.push('confirm'); assert.equal(result.clientId, 'fixture'); return true; },
    async reply(action, status) { calls.push(status); assert.equal(action.chatId, '222'); },
  };
  const worker = box => new Dispatcher(box, { ready: async () => true, station });
  await worker(inbox).tick();
  assert.deepEqual(calls, ['save']);
  const reopened = new Inbox(inbox.dir, { minFreeBytes: 0 });
  await worker(reopened).tick();
  assert.deepEqual(calls, ['save', 'confirm']);
  await worker(reopened).tick();
  assert.deepEqual(calls, ['save', 'confirm', 'menu']);
  assert.equal(reopened.read(mapped.key).phase, 'DELIVERED');
  assert.doesNotMatch(fs.readFileSync(filename, 'utf8'), new RegExp(fixturePhone));
  assert.equal(reopened.accept(raw, mapped).duplicate, true);
  await worker(reopened).tick();
  assert.deepEqual(calls, ['save', 'confirm', 'menu']);
});

test('an unconfirmed CUP write never opens the menu', async t => {
  const inbox = fixture(t);
  const raw = contact();
  const mapped = mapUpdate(raw, botId, true, false, false, contactToken);
  inbox.accept(raw, mapped);
  const worker = new Dispatcher(inbox, { ready: async () => true, station: {
    contactEnabled: true, saveContact: async () => ({}), confirmContact: async () => false,
    reply: async () => assert.fail('CUP persistence was never confirmed')
  } });
  await worker.tick();
  await worker.tick();
  await worker.tick();
  assert.equal(inbox.read(mapped.key).reason, 'STATION_CONTACT_UNCONFIRMED');
});

test('station contact accepts a dedicated token on legacy and credentialed CUP ingress', () => {
  const dedicated = 'a'.repeat(43);
  const legacy = { stationContactEnabled: true, stationBotToken: 'fixture-station-bot', stationContactIngressToken: dedicated };

  assert.doesNotThrow(() => validateStationContactConfiguration(legacy));
  assert.doesNotThrow(() => validateStationContactConfiguration({ ...legacy, ingressToken: 'b'.repeat(43) }));
  assert.doesNotThrow(() => validateStationContactConfiguration({ stationContactEnabled: false }));

  for (const invalid of [
    { stationContactIngressToken: undefined },
    { stationContactIngressToken: 'short' },
    { stationBotToken: undefined },
    { ingressToken: dedicated },
    { webhookSecret: dedicated },
    { stationBotToken: dedicated },
    { mediaIngressToken: dedicated },
    { cupStagingHandoff: { proofKey: dedicated } },
    { cupStagingTicketReplies: { key: dedicated } },
  ]) {
    assert.throws(() => validateStationContactConfiguration({ ...legacy, ...invalid }), /STATION_CONTACT_CONFIGURATION/);
  }
});

test('the unverified /station reply offers MAX contact sharing', async () => {
  const sent = [];
  const service = createStationService({ botId, stationBotToken: contactToken, stationContactEnabled: true },
    undefined, async (url, opts) => {
      if (url.pathname === '/me') return { user_id: 333, is_bot: true };
      assert.equal(url.searchParams.get('chat_id'), '222');
      sent.push(JSON.parse(opts.body));
      return { message: { body: { mid: 'sent-fixture' } } };
    });
  await service.reply({ type: 'menu', chatId: '222' }, 'denied');
  assert.deepEqual(sent[0].attachments[0].payload.buttons, [[{ type: 'request_contact', text: 'Поделиться номером' }]]);
});

const identity = { connector: 'MAX_BOT', externalUserId: '111', externalChatId: '222' };
const verifiedClient = { id: 'fixture-client', authStatus: 'VERIFIED', identities: [identity] };
const stationId = 'Terehovo';
const stationName = 'Терехово';
const stationReceipt = dto => ({
  message: { id: 'fixture-selection-message', connector: 'MAX_BOT', direction: 'INBOUND', kind: 'STATION_SELECTION',
    externalMessageId: dto.externalMessageId, stationId },
  dialog: { id: 'fixture-dialog', stationId, stationName },
  client: { id: verifiedClient.id, currentStationId: stationId },
});

test('station command is opt-in, and photo captions stay on the unchanged media path', () => {
  const raw = command();
  assert.equal(mapUpdate(raw, botId).dtos[0].text, '/station');
  assert.deepEqual(mapUpdate(raw, botId, true).stationAction, { type: 'menu', userId: '111', chatId: '222' });
  raw.message.body.attachments = [{ type: 'image', payload: { url: 'https://fixture.invalid/photo.jpg' } }];
  const media = mapUpdate(raw, botId, true);
  assert.equal(media.stationAction, undefined);
  assert.deepEqual(media, mapUpdate(raw, botId));
  assert.equal(media.dtos[0].attachments[0].type, 'IMAGE');
});

test('callback uses the human actor and stable click ID with reviewed station actions only', () => {
  assert.throws(() => mapUpdate(callback(), botId), /UNSUPPORTED_UPDATE/);
  for (const [index, [button]] of stationButtons().entries()) {
    const raw = callback(`fixture-${index}`, button.payload);
    const { key, stationAction } = mapUpdate(raw, botId, true);
    assert.equal(stationAction.dto.action, button.payload.slice('station:'.length));
    assert.equal(stationAction.dto.selectedStationName, button.text);
    assert.equal(stationAction.dto.externalUserId, '111');
    assert.equal(stationAction.dto.externalChatId, '222');
    assert.equal(stationAction.dto.externalMessageId, `max-station-${key}`);
    assert.equal(stationAction.dto.text, `Клиент выбрал станцию: ${button.text}`);
  }
  assert.equal(mapUpdate(callback('legacy', 'tereh'), botId, true).stationAction.dto.action, 'tereh');
  assert.notEqual(mapUpdate(callback('a'), botId, true).key, mapUpdate(callback('b'), botId, true).key);
  const missingChat = callback('missing-chat');
  missingChat.message.recipient.chat_id = null;
  for (const raw of [callback('unknown', 'station:anywhere'), { ...callback(), message: null }, missingChat]) {
    assert.equal(mapUpdate(raw, botId, true).ignored, 'NON_STATION_CALLBACK');
  }
  const otherRecipient = callback(); otherRecipient.message.recipient.user_id = 444;
  assert.throws(() => mapUpdate(otherRecipient, botId, true), /CALLBACK_RECIPIENT_MISMATCH/);
  const otherBot = callback(); otherBot.message.sender.user_id = 444;
  assert.throws(() => mapUpdate(otherBot, botId, true), /INVALID_CALLBACK_ACTOR/);
  const botClick = callback(); botClick.callback.user.is_bot = true;
  assert.throws(() => mapUpdate(botClick, botId, true), /INVALID_CALLBACK_ACTOR/);
});

test('HTTP webhook ACKs accepted station clicks durably and deduplicates them before dispatch', async t => {
  const inbox = fixture(t);
  const server = createIngress({ secret, botId, inbox, stationEnabled: true });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/webhook`;
  const send = (raw, authorized = true) => fetch(url, { method: 'POST', body: JSON.stringify(raw),
    headers: { 'content-type': 'application/json', ...(authorized ? { 'x-max-bot-api-secret': secret } : {}) } });
  assert.equal((await send(callback(), false)).status, 401);
  assert.equal(inbox.counts().records, 0);
  assert.equal((await (await send(callback())).json()).duplicate, false);
  assert.equal((await (await send(callback())).json()).duplicate, true);
  assert.equal((await send(callback('fixture-click', 'station:kuncev'))).status, 409);
  assert.equal(new Inbox(inbox.dir, { minFreeBytes: 0 }).counts().QUEUED, 1);
});

test('new station commands open menu once; a command accepted by the old receiver is not replayed', async t => {
  const inbox = fixture(t), past = command('past');
  inbox.accept(past, mapUpdate(past, botId));
  assert.equal(inbox.accept(past, mapUpdate(past, botId, true)).duplicate, true);
  const fresh = command('fresh');
  inbox.accept(fresh, mapUpdate(fresh, botId, true));
  const seen = [];
  const worker = new Dispatcher(inbox, {
    ready: async () => true, post: async dto => { seen.push(dto.text); return stationReceipt(dto); },
    confirm: async () => true,
    station: { verifiedOwner: async () => verifiedClient.id, reply: async (_, outcome) => { seen.push(outcome); } },
  });
  await worker.tick();
  assert.deepEqual(seen, ['/station', 'menu']);
  assert.equal(inbox.counts().DELIVERED, 2);
});

test('Завидово uses the LK station in CUP and rejects a different station with the same name', async t => {
  const id = '35a83a42-cf68-4c1c-ba1a-7fb5f1c744e9';
  const button = { type: 'callback', text: 'Завидово', payload: 'station:zavidovo' };
  assert.deepEqual(stationButtons().flat().filter(b => b.text === button.text || b.payload === button.payload), [button]);
  for (const returnedId of [id, stationId]) {
    const inbox = fixture(t), raw = callback('fixture-zav', button.payload);
    const mapped = mapUpdate(raw, botId, true, true, true);
    assert.equal(mapped.stationAction.dto.selectedStationId, id);
    assert.equal(mapped.stationAction.dto.selectedStationName, button.text);
    inbox.accept(raw, mapped);
    const seen = [];
    const worker = new Dispatcher(inbox, {
      ready: async () => true,
      post: async dto => {
        seen.push(dto.selectedStationId);
        const receipt = stationReceipt(dto);
        receipt.message.stationId = receipt.dialog.stationId = receipt.client.currentStationId = returnedId;
        receipt.dialog.stationName = button.text;
        return receipt;
      },
      confirm: async () => { seen.push('confirmed'); return true; },
      station: { verifiedOwner: async () => verifiedClient.id, reply: async (_, outcome) => { seen.push(outcome); } },
    });
    await worker.tick();
    await worker.tick();
    assert.deepEqual(seen, returnedId === id ? [id, 'confirmed', 'saved'] : [id]);
    if (returnedId !== id) assert.equal(inbox.read(mapped.key).reason, 'INVALID_RECEIPT');
  }
});

test('verified callback posts once, confirms before answering, and resumes after restarting', async t => {
  const inbox = fixture(t), raw = callback(), mapped = mapUpdate(raw, botId, true);
  inbox.accept(raw, mapped);
  const seen = [];
  const options = {
    ready: async () => true,
    post: async dto => { seen.push('CUP POST'); assert.deepEqual(dto, mapped.stationAction.dto); return stationReceipt(dto); },
    confirm: async (_, receipt) => { seen.push('CUP majority'); return receipt.stationId === stationId; },
    station: { verifiedOwner: async () => verifiedClient.id, reply: async (_, outcome) => { seen.push(outcome); } },
  };
  const worker = new Dispatcher(inbox, options);
  await worker.tick();
  assert.deepEqual(seen, ['CUP POST', 'CUP majority']);
  assert.equal(inbox.read(mapped.key).stationReply, 'saved');
  const onDisk = JSON.parse(fs.readFileSync(path.join(inbox.dir, mapped.key + '.json'), 'utf8'));
  assert.equal(onDisk.phase, 'REVIEW');
  assert.equal(onDisk.stationPhase, 'QUEUED');
  const reopened = new Inbox(inbox.dir, { minFreeBytes: 0 });
  const restarted = new Dispatcher(reopened, options);
  await restarted.tick();
  await restarted.tick();
  assert.deepEqual(seen, ['CUP POST', 'CUP majority', 'saved']);
  assert.equal(reopened.counts().DELIVERED, 1);
});

test('unverified callbacks never write CUP, and uncertain MAX replies never replay across restart', async t => {
  const inbox = fixture(t), raw = callback(), mapped = mapUpdate(raw, botId, true);
  inbox.accept(raw, mapped);
  const seen = [];
  const options = {
    ready: async () => true,
    post: async () => { seen.push('CUP POST'); },
    confirm: async () => { seen.push('CUP majority'); },
    station: { verifiedOwner: async () => null, reply: async (_, outcome) => { seen.push(outcome); throw Error('lost response'); } },
  };
  await new Dispatcher(inbox, options).tick();
  const reopened = new Inbox(inbox.dir, { minFreeBytes: 0 });
  await new Dispatcher(reopened, options).tick();
  assert.deepEqual(seen, ['denied']);
  assert.equal(reopened.read(mapped.key).reason, 'UNKNOWN_STATION_REPLY');

  const interrupted = callback('interrupted-reply'), stored = mapUpdate(interrupted, botId, true);
  reopened.accept(interrupted, stored);
  reopened.write({ ...reopened.read(stored.key), stationReply: 'saved', phase: 'DISPATCH_INTENT' });
  const restarted = new Inbox(inbox.dir, { minFreeBytes: 0 });
  await new Dispatcher(restarted, options).tick();
  assert.deepEqual(seen, ['denied']);
  assert.equal(restarted.read(stored.key).reason, 'UNKNOWN_STATION_REPLY');
});

test('pause raised during owner lookup prevents both a CUP write and a MAX reply', async t => {
  const inbox = fixture(t), raw = callback(), mapped = mapUpdate(raw, botId, true);
  inbox.accept(raw, mapped);
  let paused = false, effects = 0;
  const worker = new Dispatcher(inbox, {
    ready: async () => true, paused: () => paused,
    post: async () => { effects++; }, confirm: async () => true,
    station: { verifiedOwner: async () => { paused = true; return verifiedClient.id; }, reply: async () => { effects++; } },
  });
  await worker.tick();
  assert.equal(inbox.read(mapped.key).phase, 'QUEUED');
  assert.equal(effects, 0);
});

test('station service validates the exact verified pair and uses fixed MAX endpoints', async () => {
  const config = { botId, stationBotToken: 'fixture-station-token', ingressToken: 'fixture-cup-token', mongo: { clients: 'clients' } };
  const calls = [];
  let client = verifiedClient, persisted = verifiedClient, providerBot = botId;
  const db = { collection(name) {
    assert.equal(name, 'clients');
    return { findOne: async (query, options) => {
      assert.deepEqual(query, { id: verifiedClient.id, authStatus: 'VERIFIED', identities: { $elemMatch: identity } });
      assert.equal(options.readConcern.level, 'majority');
      return persisted;
    } };
  } };
  const request = async (url, options) => {
    calls.push([url, options]);
    if (url.pathname.endsWith('/resolve')) return { client };
    if (url.pathname === '/me') return { is_bot: true, user_id: providerBot };
    if (url.pathname === '/messages') return { message: { body: { mid: 'fixture-sent-mid' } } };
    return { success: true };
  };
  const service = createStationService(config, db, request);
  const menu = mapUpdate(command(), botId, true).stationAction;
  const selection = mapUpdate(callback(), botId, true).stationAction;
  client = { ...verifiedClient, identities: [{ ...identity, externalChatId: 'other' }] };
  assert.equal(await service.verifiedOwner(selection), null);
  client = verifiedClient;
  persisted = null;
  await assert.rejects(service.verifiedOwner(selection), /STATION_OWNER_PERSISTENCE/);
  persisted = verifiedClient;
  providerBot = '444';
  await assert.rejects(service.verifiedOwner(selection), /STATION_BOT_IDENTITY/);
  providerBot = botId;
  assert.equal(await service.verifiedOwner(selection), verifiedClient.id);
  assert.equal(await service.recipientStation(selection), null);
  client = { ...verifiedClient, currentStationId: 'UNASSIGNED' };
  assert.equal(await service.recipientStation(selection), null);
  client = { ...verifiedClient, currentStationId: stationId };
  assert.equal(await service.recipientStation(selection), verifiedClient.id);
  await service.reply(menu, 'menu');
  await service.reply(selection, 'saved');
  const [lookup, lookupOptions] = calls[0];
  assert.equal(lookup.origin, 'http://127.0.0.1:3000');
  assert.equal(lookup.searchParams.get('connector'), 'MAX_BOT');
  assert.deepEqual(lookupOptions.headers, { 'x-integration-token': config.ingressToken });
  const [[send, sendOptions], [answer, answerOptions]] = calls.slice(-2);
  assert.equal(send.href, 'https://platform-api2.max.ru/messages?chat_id=222');
  assert.equal(sendOptions.headers.authorization, config.stationBotToken);
  assert.deepEqual(JSON.parse(sendOptions.body).attachments[0].payload.buttons, stationButtons());
  assert.equal(answer.href, 'https://platform-api2.max.ru/answers?callback_id=fixture-click');
  assert.deepEqual(JSON.parse(answerOptions.body).message.attachments, []);
  assert.match(JSON.parse(answerOptions.body).message.text, /Станция Терехово сохранена/);
});

test('persistence proof requires the canonical station on the CUP message, dialog and verified profile', async () => {
  const { dto } = mapUpdate(callback(), botId, true).stationAction;
  const receipt = { message: { id: 'message' }, dialogId: 'dialog', clientId: verifiedClient.id, stationId };
  const rows = {
    serviceMessages: { ...dto, kind: 'STATION_SELECTION', stationId, dialogId: 'dialog', clientId: verifiedClient.id, createdAt: dto.timestamp },
    dialogs: { stationId, updatedAt: dto.timestamp },
    clients: { ...verifiedClient, currentStationId: stationId },
  };
  const db = { collection: name => ({ findOne: async () => rows[name] }) };
  const confirm = persistenceConfirmer(db, { messages: 'messages', serviceMessages: 'serviceMessages', dialogs: 'dialogs', clients: 'clients' }, { waitMs: 0, sleepMs: 0 });
  assert.equal(await confirm(dto, receipt), true);
  for (const [row, field] of [['serviceMessages', 'stationId'], ['serviceMessages', 'kind'], ['dialogs', 'stationId'], ['clients', 'currentStationId'], ['clients', 'authStatus']]) {
    const value = rows[row][field];
    rows[row][field] = 'wrong';
    assert.equal(await confirm(dto, receipt), false);
    rows[row][field] = value;
  }
});
