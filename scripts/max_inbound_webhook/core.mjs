import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Recipients, recipientCallback } from './recipient.mjs';
import { mapCupTicketMessage } from './cup-ticket-replies.mjs';
import { CUP_HANDOFF_WINDOW_MS, cupHandoffStartKey, mapCupHandoff } from './cup-handoff.mjs';

export const sha = value => crypto.createHash('sha256').update(value).digest('hex');
export const need = (condition, code) => { if (!condition) throw new Error(code); };
const object = x => x && typeof x === 'object' && !Array.isArray(x);
const stable = x => Array.isArray(x) ? x.map(stable) : object(x) ? Object.fromEntries(Object.keys(x).sort().map(k => [k, stable(x[k])])) : x;
export const canonical = x => JSON.stringify(stable(x));
const id = x => {
  if (typeof x === 'number') { need(Number.isSafeInteger(x), 'UNSAFE_ID'); return String(x); }
  need(typeof x === 'string' && x.length > 0 && x.length <= 200 && ![...x].some(char => char.charCodeAt(0) <= 0x20), 'INVALID_ID'); return x;
};
const syncDirectory = dir => { const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } };
export function privateDirectory(dir) {
  const st = fs.lstatSync(dir);
  need(st.isDirectory() && !st.isSymbolicLink() && fs.realpathSync(dir) === path.resolve(dir)
    && st.uid === process.getuid() && (st.mode & 0o777) === 0o700, 'DIRECTORY_CUSTODY');
}
export function readPrivate(file, maxBytes = 1_048_576) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try { const st = fs.fstatSync(fd); need(st.isFile() && st.uid === process.getuid() && st.nlink === 1 && (st.mode & 0o777) === 0o600 && st.size <= maxBytes, 'FILE_CUSTODY'); return fs.readFileSync(fd); }
  finally { fs.closeSync(fd); }
}
export function validSecret(secret) { return typeof secret === 'string' && /^[a-f0-9]{64}$/.test(secret); }
export function authorized(rawHeaders, secret) {
  need(validSecret(secret), 'SECRET_CONFIGURATION');
  const values = [];
  for (let i = 0; i < rawHeaders.length; i += 2) if (rawHeaders[i].toLowerCase() === 'x-max-bot-api-secret') values.push(rawHeaders[i + 1]);
  if (values.length !== 1 || !validSecret(values[0])) return false;
  return crypto.timingSafeEqual(Buffer.from(values[0]), Buffer.from(secret));
}

const STATIONS = new Map([
  ['nagat', 'Нагатинская'], ['nagat_p', 'Нагатинская Премиум'], ['tereh', 'Терехово'],
  ['kuncev', 'Сколково'], ['yas', 'Ясенево'], ['seleger', 'Селигерская'],
  ['piter', 'Питер'], ['sochi', 'Сочи'], ['kotelniki', 'Котельники'],
  ['shcherbinka', 'Щербинка'], ['lyubertsy', 'Люберцы'], ['kolomna', 'Коломна'],
  ['t-sbora', 'Точка сбора'],
]);
const stationPayloadPrefix = 'station:';
export function stationButtons() {
  return Array.from(STATIONS, ([code, text]) => [{ type: 'callback', text, payload: stationPayloadPrefix + code }]);
}

function mapStationContact(raw, message, key, userId, chatId, token) {
  const attachments = message.body.attachments ?? [];
  if (!attachments.some(attachment => attachment.type === 'contact')) return undefined;
  const contactReceipt = { update_type: 'message_created', eventDigest: sha(canonical(raw)) };
  const payload = attachments.length === 1 ? attachments[0].payload : undefined;
  const vcard = payload?.vcf_info;
  const signature = payload?.hash;
  const contactOwner = payload?.max_info?.user_id;
  const expectedOwner = payload?.max_info == null || (
    payload.max_info.is_bot === false && String(contactOwner) === userId &&
    (typeof contactOwner === 'string' || Number.isSafeInteger(contactOwner))
  );
  const principal = /^[1-9]\d{0,18}$/;
  if (message.link != null || !principal.test(userId) || !principal.test(chatId) ||
      typeof vcard !== 'string' || vcard.length > 4096 ||
      typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature) || !expectedOwner) {
    return { key, contactReceipt, ignored: 'UNVERIFIED_MAX_CONTACT' };
  }
  const card = vcard.replace(/\\r\\n/g, '\r\n');
  const expected = crypto.createHmac('sha256', token).update(card).digest();
  const lines = card.trimEnd().split(/\r?\n/);
  const telephone = lines.filter(line => /^TEL[;:]/i.test(line));
  const match = telephone.length === 1 && telephone[0].match(/^TEL(?:;[^:\r\n]*)?:(\+?[0-9][0-9 ()-]*)$/i);
  if (!crypto.timingSafeEqual(Buffer.from(signature, 'hex'), expected) ||
      lines[0] !== 'BEGIN:VCARD' || lines.at(-1) !== 'END:VCARD' || !match ||
      lines.some(line => /^[ \t]/.test(line))) {
    return { key, contactReceipt, ignored: 'UNVERIFIED_MAX_CONTACT' };
  }
  const digits = match[1].replace(/\D/g, '');
  const phone = digits.length === 11 && digits.startsWith('8') ? '7' + digits.slice(1)
    : digits.length === 10 ? '7' + digits : digits;
  if (!/^[1-9]\d{10,14}$/.test(phone)) {
    return { key, contactReceipt, ignored: 'UNVERIFIED_MAX_CONTACT' };
  }
  return {
    key, contactReceipt,
    stationContact: {
      userId, chatId, externalUserId: userId, externalChatId: chatId,
      externalMessageId: 'max-contact-' + key, phone,
    },
  };
}

function mapStationCallback(raw, botId) {
  const callback = raw.callback;
  need(object(callback), 'INVALID_CALLBACK');
  const callbackId = id(callback.callback_id);
  const key = sha(`MAX_BOT\0message_callback\0${callbackId}`);
  const code = typeof callback.payload === 'string' && callback.payload.startsWith(stationPayloadPrefix)
    ? callback.payload.slice(stationPayloadPrefix.length)
    : callback.payload;
  const station = STATIONS.get(code);
  const m = raw.message;
  if (!station || m?.recipient?.chat_type !== 'dialog' || m.recipient.chat_id == null) return { key, ignored: 'NON_STATION_CALLBACK' };
  need(m.sender?.is_bot === true && id(m.sender.user_id) === botId && callback.user?.is_bot === false, 'INVALID_CALLBACK_ACTOR');
  const userId = id(callback.user.user_id), chatId = id(m.recipient.chat_id);
  if (m.recipient.user_id != null) need(id(m.recipient.user_id) === userId, 'CALLBACK_RECIPIENT_MISMATCH');
  const time = callback.timestamp ?? raw.timestamp;
  need(Number.isSafeInteger(time) && time > 0 && time < 8_640_000_000_000_000, 'INVALID_TIMESTAMP');
  const name = [callback.user.first_name, callback.user.last_name].filter(x => typeof x === 'string').join(' ').trim().slice(0, 160) || 'Клиент MAX';
  const dto = {
    connector: 'MAX_BOT', channel: 'MAX', direction: 'INBOUND', authorType: 'CLIENT', senderIsBot: false,
    deliverToClient: false, externalUserId: userId, externalChatId: chatId, externalMessageId: `max-station-${key}`,
    displayName: name, senderName: name, timestamp: new Date(time).toISOString(),
    eventType: 'STATION_SELECTED', kind: 'STATION_SELECTION', action: code, selectedStationName: station,
    text: `Клиент выбрал станцию: ${station}`,
  };
  return { key, stationAction: { type: 'select', userId, chatId, callbackId, dto } };
}

const disabledCUPStart = 'CUP_HANDOFF_DISABLED';
const invalidCUPStartErrors = new Set(['CUP_HANDOFF_PAYLOAD', 'CUP_HANDOFF_ACTOR', 'CUP_HANDOFF_ID']);

function mapBotStarted(raw, botId, cupHandoffEnabled) {
  let handoff;
  let ignored = 'NON_CUP_HANDOFF_START';
  try {
    handoff = mapCupHandoff(raw, botId);
  } catch (error) {
    if (!invalidCUPStartErrors.has(error.message)) throw error;
    ignored = 'INVALID_CUP_HANDOFF_START';
  }
  if (handoff && cupHandoffEnabled) return handoff;
  if (handoff) ignored = disabledCUPStart;
  const eventDigest = sha(canonical(raw));
  return {
    key: handoff?.key ?? sha(`MAX_BOT\0ignored_bot_started\0${eventDigest}`),
    ignored,
    botStartedReceipt: { update_type: 'bot_started', eventDigest },
  };
}

// Station selections use a separate, allowlisted callback path. Ordinary messages carry content only.
export function mapUpdate(raw, botId, stationEnabled = false, cupHandoffEnabled = false, cupTicketsEnabled = false,
  stationContactToken) {
  if (object(raw) && raw.update_type === 'bot_started') return mapBotStarted(raw, botId, cupHandoffEnabled);
  if (cupHandoffEnabled) {
    const handoff = mapCupHandoff(raw, botId);
    if (handoff) return handoff;
  }
  if (cupTicketsEnabled && raw?.update_type === 'message_callback') {
    const control = recipientCallback(raw, botId);
    if (control) return { key: sha(`MAX_BOT\0message_callback\0${id(raw.callback.callback_id)}`), cupTicketMessage: control };
  }
  if (stationEnabled && raw?.update_type === 'message_callback') return mapStationCallback(raw, botId);
  need(object(raw) && raw.update_type === 'message_created', 'UNSUPPORTED_UPDATE');
  const m = raw.message; need(object(m) && object(m.sender) && object(m.recipient), 'INVALID_MESSAGE');
  const user = id(m.sender.user_id), chat = id(m.recipient.chat_id);
  const mid = m.body === null ? `bodyless-${sha(canonical(raw))}` : id(m.body?.mid);
  if (m.sender.is_bot === true) return { ignored: 'BOT_ECHO', key: sha(`MAX_BOT\0${mid}`) };
  need(m.sender.is_bot === false, 'SENDER_CLASSIFICATION');
  if (m.recipient.chat_type !== 'dialog') return { ignored: 'NON_DIALOG', key: sha(`MAX_BOT\0${mid}`) };
  if (m.recipient.user_id !== undefined && m.recipient.user_id !== null) need(id(m.recipient.user_id) === botId, 'WRONG_BOT');
  if (m.body === null) return { key: sha(`MAX_BOT\0message_created\0${mid}`), hash: sha(canonical(raw)), dtos: [], review: 'BODYLESS_MESSAGE' };
  need(object(m.body), 'INVALID_MESSAGE');
  const timestamp = m.timestamp ?? raw.timestamp;
  need(Number.isSafeInteger(timestamp) && timestamp > 0 && timestamp < 8_640_000_000_000_000, 'INVALID_TIMESTAMP');
  const at = new Date(timestamp).toISOString();
  need(m.body.text === undefined || m.body.text === null || typeof m.body.text === 'string', 'INVALID_TEXT');
  need(m.body.attachments === undefined || m.body.attachments === null || Array.isArray(m.body.attachments), 'INVALID_ATTACHMENTS');
  const attachments = m.body.attachments ?? []; need(attachments.length <= 30, 'TOO_MANY_ATTACHMENTS');
  const images = [], types = [];
  for (const attachment of attachments) {
    need(object(attachment) && typeof attachment.type === 'string' && /^[a-z_]{1,40}$/.test(attachment.type), 'INVALID_ATTACHMENT');
    types.push(attachment.type);
    if (attachment.type === 'image') {
      const value = attachment.payload?.url;
      if (typeof value === 'string' && value.length <= 8000) {
        try { const u = new URL(value); if (u.protocol === 'https:' && !u.username && !u.password && !u.hash) images.push({ type: 'IMAGE', url: value }); } catch { /* raw attachment remains in metadata/inbox */ }
      }
    }
  }
  let text = (m.body.text ?? '').trim();
  const key = sha(`MAX_BOT\0message_created\0${mid}`);
  if (stationEnabled && stationContactToken) {
    const contact = mapStationContact(raw, m, key, user, chat, stationContactToken);
    if (contact) return contact;
  }
  if (stationEnabled && text === '/station' && attachments.length === 0) {
    return { key, stationAction: { type: 'menu', userId: user, chatId: chat } };
  }
  if (cupTicketsEnabled && text === '/recipient' && !attachments.length) {
    return { key, cupTicketMessage: { subject: user, chat, sentAt: timestamp, control: { action: 'command' } } };
  }
  const cupTicketMessage = cupTicketsEnabled
    ? mapCupTicketMessage(m, { user, chat, mid, timestamp, text, attachments })
    : undefined;
  if (!text) text = types.length ? `[Вложение MAX: ${types.join(', ')}]` : '[Сообщение MAX без текста]';
  // Preserve long messages in full as bounded ordered parts accepted by the current CUP DTO.
  const chunks = []; for (let i = 0; i < text.length; i += 1900) { const chunk = text.slice(i, i + 1900).trim(); if (chunk) chunks.push(chunk); }
  need(chunks.length <= 40 && images.length <= 10, 'MESSAGE_TOO_LARGE');
  const name = [m.sender.first_name, m.sender.last_name].filter(x => typeof x === 'string').join(' ').trim().slice(0, 160) || 'Клиент MAX';
  const dtos = chunks.map((chunk, index) => ({
    connector: 'MAX_BOT', channel: 'MAX', direction: 'INBOUND', authorType: 'CLIENT', senderIsBot: false,
    deliverToClient: false, externalUserId: user, externalChatId: chat,
    externalMessageId: index === 0 ? mid : `max-part-${key}-${index + 1}`,
    displayName: name, senderName: name, timestamp: at, text: chunk,
    kind: 'TEXT',
    ...(index === 0 && images.length ? { attachments: images } : {}),
    meta: { provider: 'max', maxWebhook: { mid, part: index + 1, parts: chunks.length, raw } },
  }));
  return { key, dtos, hash: sha(canonical(raw)), ...(cupTicketMessage && { cupTicketMessage }) };
}

function cupContactKey(subject, chat) {
  return sha(`MAX_CUP_CONTACT\0${subject}\0${chat}`);
}

export class Inbox {
  constructor(dir, { maxRecords = 20_000, maxBytes = 1_073_741_824, minFreeBytes = 268_435_456 } = {}) {
    privateDirectory(dir); this.dir = dir; this.maxRecords = maxRecords; this.maxBytes = maxBytes; this.minFreeBytes = minFreeBytes;
    this.hiddenTickets = new Map();
    this.preferences = new Map(); this.index = new Map(); this.cupContacts = new Set(); this.bytes = 0;
    for (const name of fs.readdirSync(dir)) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) { need(name.startsWith('.tmp-') || name === '.runtime.lock', 'UNKNOWN_INBOX_FILE'); if (name === '.runtime.lock') readPrivate(path.join(dir, name), 1024); continue; }
      const record = this.read(name.slice(0, 64)); this.index.set(record.key, this.summary(record)); this.trackCupContact(record); this.bytes += fs.statSync(path.join(dir, name)).size;
    }
  }
  trackCupContact(record) {
    if (record.hiddenTickets) {
      const { subject, chat } = record.cupTicketMessage;
      const key = subject + '/' + chat;
      if (!this.hiddenTickets.has(key)) this.hiddenTickets.set(key, new Set());
      for (const id of record.hiddenTickets) this.hiddenTickets.get(key).add(id);
    }
    if (record.preference) {
      const { subject, chat } = record.cupTicketMessage;
      const key = subject + '/' + chat;
      if ((this.preferences.get(key)?.version ?? 0) <= record.preference.version) {
        this.preferences.set(key, record.preference);
      }
    }
    if (record.cupHandoffConfirmationDigest) {
      const { userId, chatId } = record.cupHandoffAction;
      this.cupContacts.add(cupContactKey(userId, chatId));
    }
  }
  summary(r) {
    return { phase: r.phase, acceptedAt: r.acceptedAt, cupHandoff: Boolean(r.cupHandoffAction),
      cupHandoffRetryAt: r.cupHandoffRetryAt,
      cupTicketPending: Boolean(r.cupTicketMessage) && r.cupTicketOutcome !== 'legacy',
      ticketContact: r.cupTicketMessage && cupContactKey(r.cupTicketMessage.subject, r.cupTicketMessage.chat),
      cupTicketRetryAt: r.cupTicketRetryAt };
  }
  read(key) {
    need(/^[a-f0-9]{64}$/.test(key), 'INVALID_KEY');
    const r = JSON.parse(readPrivate(path.join(this.dir, key + '.json'), 4_194_304));
    need(r.version === 1 && r.key === key && r.hash === sha(canonical(r.raw)) && Array.isArray(r.dtos) && r.dtoHash === sha(canonical(r.dtos))
      && Number.isSafeInteger(r.nextPart) && r.nextPart >= 0 && r.nextPart <= r.dtos.length
      && ['QUEUED', 'DISPATCH_INTENT', 'RECEIPT', 'DELIVERED', 'REVIEW', 'IGNORED'].includes(r.phase), 'INBOX_CORRUPT');
    if (r.stationAction !== undefined) {
      need(object(r.stationAction) && r.stationActionHash === sha(canonical(r.stationAction)) && r.dtos.length === 0
        && ['menu', 'select'].includes(r.stationAction.type)
        && (r.stationReply === undefined || ['menu', 'denied', 'saved'].includes(r.stationReply)), 'INBOX_STATION_CORRUPT');
    }
    if (r.stationPhase !== undefined) {
      need(r.stationAction && r.phase === 'REVIEW' && ['QUEUED', 'DISPATCH_INTENT', 'RECEIPT'].includes(r.stationPhase), 'INBOX_STATION_PHASE');
      r.phase = r.stationPhase;
      delete r.stationPhase;
    }
    if (r.stationContact !== undefined) {
      need(!r.stationAction && r.dtos.length === 0 && r.phase === 'REVIEW' &&
        r.stationContactHash === sha(canonical(r.stationContact)) &&
        ['QUEUED', 'DISPATCH_INTENT', 'RECEIPT'].includes(r.stationContactPhase) &&
        [undefined, 'menu', 'contact-conflict'].includes(r.stationReply), 'INBOX_STATION_CONTACT_CORRUPT');
      r.phase = r.stationContactPhase;
      delete r.stationContactPhase;
    }
    if (r.cupHandoffAction !== undefined) {
      need(!r.stationAction && object(r.cupHandoffAction) && r.dtos.length === 0
        && Number.isFinite(Date.parse(r.acceptedAt)) && r.cupHandoffActionHash === sha(canonical(r.cupHandoffAction))
        && ['start', 'confirm'].includes(r.cupHandoffAction.type), 'INBOX_CUP_HANDOFF_CORRUPT');
    }
    if (r.cupHandoffConfirmationDigest !== undefined) {
      need(r.cupHandoffAction?.type === 'confirm' && /^[a-f0-9]{64}$/.test(r.cupHandoffConfirmationDigest),
        'INBOX_CUP_HANDOFF_CONFIRMATION');
    }
    if (r.cupHandoffPhase !== undefined) {
      need(r.cupHandoffAction && r.phase === 'REVIEW'
        && ['QUEUED', 'DISPATCH_INTENT'].includes(r.cupHandoffPhase), 'INBOX_CUP_HANDOFF_PHASE');
      r.phase = r.cupHandoffPhase;
      delete r.cupHandoffPhase;
    }
    if (r.cupTicketMessage !== undefined) {
      need(object(r.cupTicketMessage) && !r.stationAction && !r.cupHandoffAction &&
        r.cupTicketHash === sha(canonical(r.cupTicketMessage)), 'INBOX_CUP_TICKET_CORRUPT');
    }
    if (r.hiddenTickets !== undefined || r.hiddenTicketsHash !== undefined) {
      need(r.cupTicketMessage && Array.isArray(r.hiddenTickets)
        && r.hiddenTicketsHash === sha(canonical([r.cupTicketHash, r.hiddenTickets])), 'INBOX_HIDDEN_TICKETS_CORRUPT');
    }
    if (r.recipientHash !== undefined || r.target || r.preference || r.menu) {
      need(r.recipientHash === this.recipientHash(r), 'INBOX_RECIPIENT_CORRUPT');
    }
    if (r.recipientPhase !== undefined) {
      need(r.cupTicketMessage && r.phase === 'REVIEW' && ['QUEUED', 'DISPATCH_INTENT', 'WAITING'].includes(r.recipientPhase),
        'INBOX_RECIPIENT_PHASE');
      r.phase = r.recipientPhase;
      delete r.recipientPhase;
    }
    if (r.cupTicketPhase !== undefined) {
      need(r.cupTicketMessage && r.phase === 'REVIEW' && ['QUEUED', 'DISPATCH_INTENT'].includes(r.cupTicketPhase),
        'INBOX_CUP_TICKET_PHASE');
      r.phase = r.cupTicketPhase;
      delete r.cupTicketPhase;
    }
    return r;
  }
  recipientHash(r) {
    return sha(canonical([r.cupTicketHash, r.target, r.previous, r.preference, r.menu, r.page, r.chosenAt]));
  }
  write(record, exclusive = false) {
    if (record.hiddenTickets) record.hiddenTicketsHash = sha(canonical([record.cupTicketHash, record.hiddenTickets]));
    if (record.cupTicketMessage) record.recipientHash = this.recipientHash(record);
    privateDirectory(this.dir); const target = path.join(this.dir, record.key + '.json');
    const oldSize = exclusive ? 0 : readPrivate(target, 4_194_304).length;
    // A previous receiver understands REVIEW and leaves unfinished station actions in custody.
    let stored = record;
    if (record.stationAction && ['QUEUED', 'DISPATCH_INTENT', 'RECEIPT'].includes(record.phase)) {
      stored = { ...record, phase: 'REVIEW', stationPhase: record.phase };
    }
    if (record.stationContact) {
      if (['QUEUED', 'DISPATCH_INTENT', 'RECEIPT'].includes(record.phase)) {
        stored = { ...record, phase: 'REVIEW', stationContactPhase: record.phase };
      } else {
        stored = { ...record };
        delete stored.stationContact;
        delete stored.stationContactHash;
        delete stored.receipt;
      }
    }
    // A previous receiver must never deliver handoff records as ordinary messages.
    if (record.cupHandoffAction && ['QUEUED', 'DISPATCH_INTENT'].includes(record.phase)) {
      stored = { ...record, phase: 'REVIEW', cupHandoffPhase: record.phase };
    }
    if ((record.cupTicketMessage?.control || record.page !== undefined || record.target)
      && record.cupTicketOutcome !== 'legacy' && ['QUEUED', 'DISPATCH_INTENT', 'WAITING'].includes(record.phase)) {
      stored = { ...record, phase: 'REVIEW', recipientPhase: record.phase };
    } else if (record.cupTicketMessage && record.cupTicketOutcome !== 'legacy' && ['QUEUED', 'DISPATCH_INTENT'].includes(record.phase)) {
      stored = { ...record, phase: 'REVIEW', cupTicketPhase: record.phase };
    }
    const body = Buffer.from(JSON.stringify(stored) + '\n'); need(body.length <= 4_194_304, 'RECORD_TOO_LARGE');
    need(this.bytes - oldSize + body.length <= this.maxBytes, 'INBOX_CAPACITY');
    const tmp = path.join(this.dir, '.tmp-' + crypto.randomUUID());
    const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeFileSync(fd, body); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    try { if (exclusive) need(!fs.existsSync(target), 'EXISTING_RECORD'); fs.renameSync(tmp, target); syncDirectory(this.dir); }
    catch (e) { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); throw e; }
    this.bytes += body.length - oldSize; this.index.set(record.key, this.summary(record)); this.trackCupContact(record);
  }
  accept(raw, mapped) {
    const storedRaw = mapped.botStartedReceipt ?? mapped.contactReceipt ?? raw;
    const hash = sha(canonical(storedRaw));
    if (this.index.has(mapped.key) || fs.existsSync(path.join(this.dir, mapped.key + '.json'))) {
      const prior = this.read(mapped.key);
      // Reopening the same deep link may generate another timestamp for the same prompt.
      const mappedStart = mapped.cupHandoffAction?.type === 'start';
      const priorStart = prior.cupHandoffAction?.type === 'start';
      const sameHandoffStart = mappedStart && priorStart
        && canonical(mapped.cupHandoffAction) === canonical(prior.cupHandoffAction);
      // Preserve the first admission across flag changes. The start key binds draft, user and chat.
      const mappedDisabledStart = mapped.ignored === disabledCUPStart;
      const priorDisabledStart = prior.phase === 'IGNORED' && prior.ignored === disabledCUPStart;
      const duplicateDisabledStart = (mappedDisabledStart && (priorStart || priorDisabledStart))
        || (mappedStart && priorDisabledStart);
      need(prior.hash === hash || sameHandoffStart || duplicateDisabledStart, 'DUPLICATE_CONFLICT');
      // Reconcile a published file after a directory-fsync error; never overwrite or POST here.
      const fd = fs.openSync(path.join(this.dir, mapped.key + '.json'), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } syncDirectory(this.dir);
      if (!this.index.has(mapped.key)) { this.bytes += fs.statSync(path.join(this.dir, mapped.key + '.json')).size; this.index.set(mapped.key, this.summary(prior)); this.trackCupContact(prior); }
      return { duplicate: true, key: mapped.key };
    }
    const capacity = fs.statfsSync(this.dir); need(Number(capacity.bavail) * Number(capacity.bsize) >= this.minFreeBytes, 'DISK_CAPACITY');
    need(this.index.size < this.maxRecords, 'INBOX_CAPACITY');
    const record = { version: 1, key: mapped.key, hash, raw: storedRaw, dtos: mapped.dtos ?? [],
      dtoHash: sha(canonical(mapped.dtos ?? [])), phase: mapped.ignored ? 'IGNORED' : mapped.review ? 'REVIEW' : 'QUEUED', ignored: mapped.ignored, reason: mapped.review, nextPart: 0, acceptedAt: new Date().toISOString() };
    if (mapped.stationAction) {
      record.stationAction = mapped.stationAction;
      record.stationActionHash = sha(canonical(mapped.stationAction));
    }
    if (mapped.stationContact) {
      record.stationContact = mapped.stationContact;
      record.stationContactHash = sha(canonical(mapped.stationContact));
    }
    if (mapped.cupHandoffAction) {
      record.cupHandoffAction = mapped.cupHandoffAction;
      record.cupHandoffActionHash = sha(canonical(mapped.cupHandoffAction));
    }
    const candidate = mapped.cupTicketMessage;
    if (candidate && this.cupContacts.has(cupContactKey(candidate.subject, candidate.chat))) {
      record.cupTicketMessage = candidate;
      record.cupTicketHash = sha(canonical(record.cupTicketMessage));
    }
    if (candidate?.control && !record.cupTicketMessage) {
      record.phase = 'IGNORED';
      record.ignored = 'UNBOUND_RECIPIENT_CONTROL';
    }
    this.write(record, true); return { duplicate: false, key: mapped.key };
  }
  counts() { const counts = { records: this.index.size, bytes: this.bytes }; for (const r of this.index.values()) counts[r.phase] = (counts[r.phase] ?? 0) + 1; return counts; }
  pending() { return [...this.index].filter(([, x]) => ['QUEUED', 'DISPATCH_INTENT', 'RECEIPT'].includes(x.phase)).sort((a, b) => a[1].acceptedAt.localeCompare(b[1].acceptedAt)).map(([key]) => key); }
}

export class Dispatcher {
  constructor(inbox, { ready, post, confirm, station, cupHandoff, cupTickets, paused = () => false }) {
    need(typeof paused === 'function', 'PAUSE_CONFIGURATION');
    this.recipients = new Recipients(inbox, cupTickets, station, () => this.stopping || this.isPaused());
    Object.assign(this, { inbox, ready, post, confirm, station, cupHandoff, cupTickets, paused }); this.running = false; this.stopping = false;
  }
  isPaused() { try { return this.paused() !== false; } catch { return true; } }
  stop() { this.stopping = true; }
  async tick() {
    if (this.running || this.stopping || this.isPaused()) return; this.running = true;
    try {
      let handoffKey;
      let cupTicketKey;
      const deferredContacts = new Set();
      for (const key of this.inbox.pending()) {
        if (this.stopping || this.isPaused()) break;
        const summary = this.inbox.index.get(key);
        if (summary.cupHandoff) {
          if (this.cupHandoff && (summary.cupHandoffRetryAt ?? 0) <= Date.now()) handoffKey ??= key;
          continue;
        }
        if (summary.cupTicketPending) {
          // A delayed selection must not be overtaken by a later message for the same recipient.
          if (deferredContacts.has(summary.ticketContact)) continue;
          deferredContacts.add(summary.ticketContact);
          if (this.cupTickets && (summary.cupTicketRetryAt ?? 0) <= Date.now()) cupTicketKey ??= key;
          continue;
        }
        await this.process(key);
      }
      // Prioritize legacy traffic and limit the separate handoff to one handoff record per tick.
      if (handoffKey && !this.stopping && !this.isPaused()) await this.process(handoffKey);
      if (cupTicketKey && !this.stopping && !this.isPaused()) await this.process(cupTicketKey);
      await this.cupTickets?.flush(() => this.stopping || this.isPaused());
    } finally { this.running = false; }
  }
  async process(key) {
    if (this.isPaused()) return;
    const r = this.inbox.read(key);
    if (r.stationContact) {
      if (this.station?.contactEnabled) await this.processStationContact(r);
      return;
    }
    if (r.cupHandoffAction) {
      if (this.cupHandoff) await this.processCupHandoff(r);
      return;
    }
    if (r.cupTicketMessage && r.cupTicketOutcome !== 'legacy') {
      if (this.cupTickets) await this.processCupTicket(r);
      if (r.cupTicketOutcome !== 'legacy') return;
    }
    if (r.stationAction && !this.station) return;
    // An intent surviving a crash is uncertain. It must never become a second POST.
    if (r.phase === 'DISPATCH_INTENT') { this.review(r, r.stationReply ? 'UNKNOWN_STATION_REPLY' : 'UNKNOWN_DISPATCH'); return; }
    if (r.phase === 'RECEIPT') { await this.verify(r); return; }
    if (r.phase !== 'QUEUED' || this.stopping || this.isPaused()) return;
    if (r.stationReply) { await this.sendStationReply(r); return; }
    if (!await this.ready() || this.stopping || this.isPaused()) return;
    if (r.stationAction) {
      let owner;
      try { owner = await this.station.verifiedOwner(r.stationAction); }
      catch { this.review(r, 'STATION_OWNER_UNCONFIRMED'); return; }
      if (this.stopping || this.isPaused()) return;
      if (!owner || r.stationAction.type === 'menu') {
        r.stationReply = owner ? 'menu' : 'denied';
        await this.sendStationReply(r);
        return;
      }
      r.stationOwnerId = owner;
    }
    const dto = r.stationAction?.dto ?? r.dtos[r.nextPart];
    r.phase = 'DISPATCH_INTENT'; this.inbox.write(r);
    let receipt;
    try { receipt = await this.post(dto); }
    catch { this.review(r, 'UNKNOWN_DISPATCH'); return; }
    const stationId = receipt?.dialog?.stationId;
    if (!receipt || !object(receipt.message) || !object(receipt.dialog) || !object(receipt.client)
      || typeof receipt.message.id !== 'string' || receipt.message.externalMessageId !== dto.externalMessageId
      || receipt.message.connector !== 'MAX_BOT' || receipt.message.direction !== 'INBOUND'
      || (r.stationAction && (receipt.client.id !== r.stationOwnerId || !stationId || stationId === 'UNASSIGNED'
        || receipt.client.currentStationId !== stationId || receipt.message.stationId !== stationId
        || receipt.dialog.stationName !== dto.selectedStationName))) {
      this.review(r, 'INVALID_RECEIPT'); return;
    }
    r.phase = 'RECEIPT'; r.receipt = { message: receipt.message, dialogId: receipt.dialog.id, clientId: receipt.client.id };
    if (r.stationAction) r.receipt.stationId = stationId;
    this.inbox.write(r); await this.verify(r);
  }
  async processCupTicket(r) {
    if (r.phase === 'DISPATCH_INTENT') {
      this.review(r, 'UNKNOWN_CUP_TICKET_HINT');
      return;
    }
    if (r.phase !== 'QUEUED' || this.stopping || this.isPaused()) return;
    if (!r.cupTicketOutcome) {
      let outcome;
      try {
        if (!r.cupTicketMessage.parentId) {
          await this.recipients.route(r);
          return;
        }
        outcome = await this.cupTickets.receive(r.cupTicketMessage);
      } catch (error) {
        if (r.phase !== 'QUEUED' || ['EIO', 'ENOSPC', 'EROFS', 'EACCES'].includes(error?.code)) throw error;
        r.cupTicketAttempts = (r.cupTicketAttempts ?? 0) + 1;
        if (r.cupTicketAttempts >= 10) {
          this.review(r, 'CUP_TICKET_RECEIVE_UNCONFIRMED');
          return;
        }
        r.cupTicketRetryAt = Date.now() + Math.min(5_000 * 2 ** (r.cupTicketAttempts - 1), 60_000);
        this.inbox.write(r);
        return;
      }
      r.cupTicketOutcome = ['unmatched', 'stale'].includes(outcome) ? 'legacy' : outcome;
      delete r.cupTicketRetryAt;
      this.inbox.write(r);
    }
    if (r.cupTicketOutcome === 'legacy') return;
    if (this.cupTickets.hasHint(r.cupTicketOutcome)) {
      if (this.stopping || this.isPaused()) return;
      r.phase = 'DISPATCH_INTENT';
      this.inbox.write(r);
      try {
        await this.cupTickets.hint(r.cupTicketMessage, r.cupTicketOutcome, () => this.stopping || this.isPaused());
      } catch {
        this.review(r, 'UNKNOWN_CUP_TICKET_HINT');
        return;
      }
    }
    r.phase = 'DELIVERED';
    this.inbox.write(r);
  }
  deferCupHandoff(r) {
    r.cupHandoffAttempts = (r.cupHandoffAttempts ?? 0) + 1;
    const delay = Math.min(5_000 * 2 ** Math.min(r.cupHandoffAttempts - 1, 4), 60_000);
    r.cupHandoffRetryAt = Date.now() + delay;
    r.phase = 'QUEUED';
    this.inbox.write(r);
  }
  async processCupHandoff(r) {
    const action = r.cupHandoffAction;
    const now = Date.now();
    const receivedAt = Date.parse(r.acceptedAt);
    if (!['QUEUED', 'DISPATCH_INTENT'].includes(r.phase) || this.stopping || this.isPaused()
      || (r.cupHandoffRetryAt ?? 0) > now) return;
    if (receivedAt + CUP_HANDOFF_WINDOW_MS <= now) {
      this.review(r, 'CUP_HANDOFF_EXPIRED'); return;
    }
    if (r.cupHandoffConfirmationDigest) {
      await this.sendCupHandoffReturn(r);
      return;
    }
    if (action.type === 'start') {
      if (r.phase !== 'QUEUED') { this.review(r, 'CUP_HANDOFF_UNKNOWN_PROMPT'); return; }
      let verified;
      try { verified = await this.cupHandoff.verifiedDialog(action); }
      catch { this.deferCupHandoff(r); return; }
      if (!verified) { this.review(r, 'CUP_HANDOFF_DIALOG_UNVERIFIED'); return; }
      if (this.stopping || this.isPaused()) return;
      r.phase = 'DISPATCH_INTENT';
      this.inbox.write(r);
      try { r.cupHandoffPromptId = await this.cupHandoff.prompt(action); }
      catch { this.review(r, 'CUP_HANDOFF_UNKNOWN_PROMPT'); return; }
    } else {
      const startKey = cupHandoffStartKey(action);
      const start = this.inbox.index.has(startKey) ? this.inbox.read(startKey) : undefined;
      if (!start || start.cupHandoffAction?.type !== 'start' || start.phase !== 'DELIVERED'
        || start.cupHandoffPromptId !== action.promptId || Date.parse(start.acceptedAt) + CUP_HANDOFF_WINDOW_MS <= receivedAt) {
        this.review(r, 'CUP_HANDOFF_PROMPT_UNPROVEN'); return;
      }
      r.phase = 'DISPATCH_INTENT';
      this.inbox.write(r);
      let result;
      try { result = await this.cupHandoff.deliverProof(action); }
      catch { this.deferCupHandoff(r); return; }
      // CUP intake binds the draft once, so an interrupted proof can be safely retried.
      if (result?.status === 'retry') { this.deferCupHandoff(r); return; }
      if (result?.status !== 'accepted' || !/^[a-f0-9]{64}$/.test(result.confirmationDigest)) {
        this.review(r, result?.status === 'conflict' ? 'CUP_HANDOFF_CONFLICT' : 'CUP_HANDOFF_REFUSED'); return;
      }
      // Persist proof acceptance before starting an independent MAX message send.
      r.cupHandoffConfirmationDigest = result.confirmationDigest;
      r.phase = 'QUEUED';
      delete r.cupHandoffRetryAt;
      this.inbox.write(r);
      return;
    }
    r.phase = 'DELIVERED';
    delete r.cupHandoffRetryAt;
    this.inbox.write(r);
  }
  async sendCupHandoffReturn(r) {
    if (r.phase !== 'QUEUED') { this.review(r, 'CUP_HANDOFF_UNKNOWN_RETURN'); return; }
    const action = r.cupHandoffAction;
    if (this.cupHandoff.confirmationDigest(action) !== r.cupHandoffConfirmationDigest) {
      this.review(r, 'CUP_HANDOFF_CONFIRMATION_KEY_CHANGED'); return;
    }
    let verified;
    try { verified = await this.cupHandoff.verifiedDialog(action); }
    catch { this.deferCupHandoff(r); return; }
    if (!verified) { this.review(r, 'CUP_HANDOFF_DIALOG_UNVERIFIED'); return; }
    if (this.stopping || this.isPaused()) return;
    r.phase = 'DISPATCH_INTENT';
    this.inbox.write(r);
    try { await this.cupHandoff.deliverReturn(action); }
    catch { this.review(r, 'CUP_HANDOFF_UNKNOWN_RETURN'); return; }
    r.phase = 'DELIVERED';
    delete r.cupHandoffRetryAt;
    this.inbox.write(r);
  }
  async verify(r) {
    let confirmed = false;
    try { confirmed = await this.confirm(r.stationAction?.dto ?? r.dtos[r.nextPart], r.receipt); } catch { /* no provider/CUP replay */ }
    if (!confirmed) { this.review(r, 'PERSISTENCE_UNCONFIRMED'); return; }
    delete r.receipt;
    if (r.stationAction) {
      r.stationReply = 'saved';
      r.phase = 'QUEUED';
    } else {
      r.nextPart += 1;
      r.phase = r.nextPart < r.dtos.length ? 'QUEUED' : 'DELIVERED';
    }
    if (r.phase === 'DELIVERED' && r.target?.station) {
      await this.recipients.chosen(r);
      return;
    }
    this.inbox.write(r);
  }
  async sendStationReply(r) {
    r.phase = 'DISPATCH_INTENT'; this.inbox.write(r);
    try { await this.station.reply(r.stationAction, r.stationReply); }
    catch { this.review(r, 'UNKNOWN_STATION_REPLY'); return; }
    r.phase = 'DELIVERED'; this.inbox.write(r);
  }
  async processStationContact(r) {
    if (r.phase === 'DISPATCH_INTENT') {
      this.review(r, r.stationReply ? 'UNKNOWN_STATION_REPLY' : 'UNKNOWN_STATION_CONTACT');
      return;
    }
    if (r.phase === 'RECEIPT') {
      let confirmed = false;
      try { confirmed = await this.station.confirmContact(r.stationContact, r.receipt); }
      catch { /* An uncertain write is never repeated here. */ }
      if (!confirmed) { this.review(r, 'STATION_CONTACT_UNCONFIRMED'); return; }
      delete r.receipt;
      r.stationReply = 'menu';
      r.phase = 'QUEUED';
      this.inbox.write(r);
      return;
    }
    if (r.phase !== 'QUEUED' || this.stopping || this.isPaused()) return;
    if (!r.stationReply) {
      if (!await this.ready() || this.stopping || this.isPaused()) return;
      r.phase = 'DISPATCH_INTENT';
      this.inbox.write(r);
      let receipt;
      try { receipt = await this.station.saveContact(r.stationContact); }
      catch { this.review(r, 'UNKNOWN_STATION_CONTACT'); return; }
      r.phase = receipt === null ? 'QUEUED' : 'RECEIPT';
      if (receipt === null) r.stationReply = 'contact-conflict';
      else r.receipt = receipt;
      this.inbox.write(r);
      return;
    }
    r.phase = 'DISPATCH_INTENT';
    this.inbox.write(r);
    try { await this.station.reply({ type: 'menu', chatId: r.stationContact.chatId }, r.stationReply); }
    catch { this.review(r, 'UNKNOWN_STATION_REPLY'); return; }
    r.phase = 'DELIVERED';
    this.inbox.write(r);
  }
  review(r, reason) {
    r.phase = 'REVIEW'; r.reason = reason; this.inbox.write(r);
  }
}
