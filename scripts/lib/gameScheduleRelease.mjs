import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { openingRoute, openingVerify, openingHelpers, openingCapability } from './zavidovoPayment.mjs';
import { composeGameQuarterRelease } from './gameQuarterRelease.mjs';
import { gameSchedulePaymentSource } from './gameSchedulePaymentSource.mjs';
import { gameScheduleReceiptSource, scheduleReceiptRequest } from './gameScheduleReceipt.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';

const read = file => readFileSync(new URL('../nodered_games_nodes/' + file, import.meta.url), 'utf8');
const handler = file => gameSchedulePaymentSource(file, read(file));
const digest = value => createHash('sha256').update(value).digest('hex');
const response = 'ae5ee70de15fe66e';
const create = 'e656cff36a8cd210';
const gate = 'ecp60_confirm_receipt_game_gate';
const prefix = 'lk1_schedule_v1_';
const id = name => prefix + name;
const inline = source => '(() => {\n' + source + '\n})()';

// Executed in the Node-RED function sandbox. Never pass a request body, provider
// response or a bearer token into the error/debug outputs.
function refusal(msg, statusCode = 409) {
  return { req: msg.req, res: msg.res, statusCode, headers: { 'Cache-Control': 'no-store' },
    payload: { code: 'GAME_PAYMENT_CONFIRM_REQUIRED', error: 'Не удалось подтвердить оплату игры' } };
}

function route(msg, lookup, prepare, legacy) {
  const path = String(msg.req?.path || msg.req?.originalUrl || msg.req?.url || '').split('?')[0];
  const body = msg.payload || {};
  const scheduled = body.metadata?.schedulePaymentVersion != null;
  const action = String(body.action || body._action || '').trim().toLowerCase();
  if (msg._scheduleLegacy === true) return legacy();
  if (/\/confirm\/?$/.test(path) || action === 'confirm') {
    // The stored draft chooses the protocol, never the caller's version flag.
    msg._scheduleOriginal = body;
    const [find, error] = lookup();
    if (!find) return [null, refusal(msg, error?.statusCode || 400)];
    return [null, null, null, null, null, find];
  }
  if (!scheduled) {
    // Older clients must not overwrite an existing versioned payment draft.
    const out = legacy();
    if (out?.[0]?.query) out[0].query = { ...out[0].query, 'metadata.schedulePaymentVersion': { $exists: false } };
    return out;
  }
  if (body.metadata.schedulePaymentVersion !== 1 || !/\/drafts?\/?$/.test(path)
    || (action && action !== 'draft') || body.expectedRevision != null || body.archived) return [null, refusal(msg)];
  msg._action = 'draft';
  const [write] = prepare();
  const record = write?.payload?.$set;
  if (!record || record.status !== 'PAYMENT_PENDING' || record.payment?.paid !== false
    || record.payment.paymentMethod !== 'WIDGET' || !record.payment.paymentRef
    || record.metadata?.paymentRef !== record.payment.paymentRef || !record.organizer?.id
    || !record.booking?.exerciseId || record.booking.bookingIds?.length !== 1
    || !Number.isFinite(record.payment.amount) || record.payment.amount <= 0
    || !['self', 'split'].includes(record.settings?.payMode)
    || (record.settings.payMode === 'self' && !record.metadata.scheduleTransactionBound)) return [null, refusal(msg)];
  const owners = record.metadata.splitPayment?.payments;
  const self = record.settings.payMode === 'self';
  const booking = record.booking.bookingIds[0];
  const owner = !self && Array.isArray(owners) && owners.length === 1 ? owners[0] : null;
  const amount = record.payment.amount * 100;
  const transaction = self ? record.payment.transactionId : owner?.transactionId;
  if (typeof transaction !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(transaction)
    || !Number.isSafeInteger(Math.round(amount)) || Math.abs(amount - Math.round(amount)) > 1e-6
    || ![record.metadata.bookingIds, record.payment.bookingIds].every(ids => Array.isArray(ids) && ids.length === 1 && ids[0] === booking)
    || (self && (record.metadata.splitPayment != null || record.metadata.source !== 'games_widget'))
    || (!self && (record.metadata.source !== 'games_split_widget' || owner?.role !== 'ORGANIZER'
      || owner.clientId !== record.organizer.id || owner.paymentRef !== record.payment.paymentRef
      || owner.bookingId !== booking || owner.amount !== record.payment.amount
      || (owner.amountMinor != null && owner.amountMinor !== Math.round(amount))))) return [null, refusal(msg)];
  // First write wins. A delayed repeat cannot replace a paid game or a previous
  // transaction binding. The client also verifies the persisted draft by GET.
  const key = 'lk1-schedule:' + record.tenantKey + ':' + record.payment.paymentRef;
  const insert = { ...write.payload.$setOnInsert, ...record, revision: 1,
    'audit.events': write.payload.$push['audit.events'].$each };
  const draft = { req: msg.req, res: msg.res, _scheduleId: record.id,
    payload: [{ _id: key }, { $setOnInsert: insert }, { upsert: true, writeConcern: { w: 'majority' } }] };
  return [null, null, null, null, null, null, draft];
}

function verify(msg, check, confirm, receipt, tenant) {
  const ctx = msg._gamePaymentConfirmCtx;
  if (msg.error || !ctx) return [null, null, refusal(msg, 503)];
  if (ctx.step === 'draft_lookup') {
    if (!Array.isArray(msg.payload) || msg.payload.length !== 1) return [null, null, refusal(msg)];
    const row = msg.payload[0];
    const original = msg._scheduleOriginal;
    delete msg._scheduleOriginal;
    if (row?.metadata?.schedulePaymentVersion == null && original?.metadata?.schedulePaymentVersion == null) {
      return [null, { req: msg.req, res: msg.res, payload: original, _scheduleLegacy: true }];
    }
    if (!tenant || row?.tenantKey !== tenant || row.metadata?.schedulePaymentVersion !== 1
      || row.archived || (original?.gameId && original.gameId !== row.id)
      || (original?.id && original.id !== row.id)
      || !['PAYMENT_PENDING', 'PAID'].includes(row.status)) return [null, null, refusal(msg)];
  }
  const [request, verified, error, , claim, readback] = check();
  if (error) return [null, null, refusal(msg, error.statusCode)];
  if (request) {
    request.followRedirects = false;
    request.maxRedirects = 0;
    request.requestTimeout = 10000;
  }
  if (!verified) return [request, null, null, claim, readback];
  const [write] = confirm(verified);
  if (!write) return [null, null, refusal(msg)];
  return [null, null, null, null, null, receipt(write)];
}

function draftAck(msg) {
  if (!msg._scheduleId || msg.error || msg.payload?.acknowledged !== true
    || msg.payload.upsertedCount !== 1) return refusal(msg);
  return { req: msg.req, res: msg.res, statusCode: 200, headers: { 'Cache-Control': 'no-store' },
    payload: { id: msg._scheduleId, revision: 1 } };
}

function safe(body, slot) {
  return refusal.toString() + '\ntry {\n' + body + '\n} catch { const failed = []; failed[' +
    slot + '] = refusal(msg, 503); return failed; }';
}

function capability(msg, env) {
  const read = key => String(env.get(key) || '').trim();
  const enabled = key => ['1', 'true'].includes(read(key).toLowerCase());
  const base = read('PADLHUB_PLATFORM_INTERNAL_API_BASE_URL').replace(/\/+$/, '');
  const port = read('LK1_SPLIT_CONFIRM_LOOPBACK_PORT');
  const ready = enabled('PADLHUB_LEGACY_ROSTER_BRIDGE_ENABLED')
    && enabled('PADLHUB_LEGACY_ROSTER_PATCH_GUARD_ENABLED')
    && !enabled('LK_PAID_SPLIT_JOIN_RECOVERY_ENABLED')
    && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(read('PADLHUB_PLATFORM_TENANT_KEY'))
    && /^(?:https:\/\/[a-z0-9.-]+|http:\/\/(?:localhost|127\.0\.0\.1))(?::[0-9]+)?\/internal\/api\/v1$/i.test(base)
    && read('PADLHUB_LEGACY_ROSTER_TOKEN').length >= 32
    && ['https://padlhub.su/seliger', 'https://lk-reserve.89-108-64-209.sslip.io/seliger'].includes(read('LK_GAME_RATINGS_ORIGIN'))
    && /^[1-9]\d{3,4}$/.test(port) && Number(port) <= 65535;
  return { req: msg.req, res: msg.res, statusCode: ready ? 200 : 503,
    headers: { 'Cache-Control': 'no-store' }, payload: { schedulePaymentVersion: ready ? 1 : null } };
}

export function composeZavidovoPayment(liveBytes) {
  if (digest(liveBytes) !== '9a198671798b42be51841dec4162f12aad34d7dda85b50e3250a666ff37660ac') {
    throw Error('Zavidovo source drift');
  }
  return compose(liveBytes, true);
}

export function composeScheduleRelease(liveBytes) {
  return compose(liveBytes, false);
}

function compose(liveBytes, opening) {
  const baseline = JSON.parse(liveBytes);
  const participant = opening ? liveBytes : composeGameQuarterRelease(liveBytes).candidateBytes;
  const graph = JSON.parse(participant);
  const byId = key => graph.find(node => node.id === key);
  const base = byId(create);
  const z = base.z;
  const lookup = read('fn_game_payment_confirm_lookup.js');
  const scoped = source => opening ? source.replaceAll('PADLHUB_PLATFORM_TENANT_KEY', 'LK1_BOOKED_OPERATION_OWNER_TENANT_KEY') : source;
  const prepare = scoped(handler('fn_create.js'));
  const router = scoped(handler('fn_game_payment_confirm_router.js'));
  const patch = byId('e0d7883bc1a9fa8c');
  const marker = 'const privateGame = msg._organizerGuardSnapshot?.privateGame;';
  const original = read('fn_patch.js');
  const delta = handler('fn_patch.js');
  const end = original.indexOf(marker) + marker.length;
  if (patch.func.split(marker).length !== 2) throw Error('Missing organizer guard');
  patch.func = patch.func.replace(marker, () => delta.slice(end - marker.length, end + delta.length - original.length));
  byId(gate).func = gameScheduleReceiptSource(byId(gate).func);
  for (const [key, file] of [['0485dea01865b2dd', 'fn_list_normalize.js'], ['d44d0fcf9250927f', 'fn_get_by_id_resp.js']]) {
    const node = byId(key);
    node.func = gameSchedulePaymentSource(file, node.func);
  }
  const routing = '(' + route.toString() + ')(msg, () => ' + inline(lookup)
    + ', () => ' + inline(prepare) + ', () => ' + (opening ? 'null' : inline(base.func)) + ')';
  base.func = safe(opening ? openingHelpers + '\nreturn (' + openingRoute.toString() + ')(msg, () => '
    + routing + ', () => ' + inline(base.func) + ', () => [null, refusal(msg)]);' : 'return ' + routing + ';', 1);
  base.wires.push([id('find')], [id(opening ? 'verify' : 'draft')]);
  base.outputs = base.wires.length;
  const checking = '(' + verify.toString() + ')(msg, () => ' + inline(router)
    + ', (msg) => ' + inline(prepare) + ', ' + scheduleReceiptRequest.toString()
    + scoped(', env.get("PADLHUB_PLATFORM_TENANT_KEY"))');
  const verification = safe(opening ? openingHelpers + '\nreturn (' + openingVerify.toString()
    + ')(msg, () => ' + checking + ', () => [null, null, refusal(msg)]);' : 'return ' + checking + ';', 2);
  const added = [];
  function add(name, settings, wires) {
    added.push({ id: id(name), z, name: 'LK1 schedule ' + name, x: 620, y: 4300 + added.length * 55, ...settings, wires });
  }
  function fn(name, func, targets) {
    add(name, { type: 'function', func, outputs: targets.length, timeout: '', noerr: 0,
      initialize: '', finalize: '', libs: [] }, targets.map(target => [target]));
  }
  function mongo(name, collection, operation, next) {
    add(name, { type: 'mongodb4', clientNode: byId('5eaf4c087c0cc668').clientNode, mode: 'collection',
      collection, operation, output: 'toArray', maxTimeMS: '5000', handleDocId: false }, [[id(next)]]);
  }
  mongo('draft', 'lk_games', 'updateOne', 'ack');
  fn('ack', refusal.toString() + '\nreturn (' + draftAck.toString() + ')(msg);', [response]);
  mongo('find', 'lk_games', 'find', 'verify');
  fn('verify', verification, [id('http'), create, response, id('claim'), id('read'), gate, ...(opening ? [id('draft')] : [])]);
  add('http', { type: 'http request', method: 'use', ret: 'obj', paytoqs: 'ignore',
    url: '', headers: [], senderr: true }, [[id('verify')]]);
  mongo('claim', 'lk_game_payment_evidence_claims', 'updateOne', 'verify');
  mongo('read', 'lk_game_payment_evidence_claims', 'find', 'verify');
  add('fail', { type: 'catch', scope: ['http', 'draft', 'find', 'claim', 'read'].map(id), uncaught: false }, [[id('error')]]);
  fn('error', refusal.toString() + '\nreturn refusal(msg, 503);', [response]);
  add('ready', { type: 'http in', method: 'get', url: opening ? '/lk/games/checkout/zavidovo' : '/lk/games/checkout/capabilities', upload: false, swaggerDoc: '' }, [[id('version')]]);
  fn('version', 'return (' + (opening ? openingCapability : capability).toString() + ')(msg, env);', [response]);
  for (const node of [...added, base, patch, byId(gate)]) {
    if (node.type === 'function') new Function('msg', 'global', 'env', 'node', node.func);
  }
  const candidateBytes = Buffer.from(JSON.stringify([...graph, ...added], null, 2) + '\n');
  if (!opening && digest(candidateBytes) !== 'de1a33cce13af3824ce57f198aa922f28ab4f707e01d3d83bd8cc90285f4eb4f') {
    throw Error('Schedule graph drift');
  }
  const allowedChanges = graph.flatMap((node, i) => {
    const fields = node.id === create ? ['func', 'outputs', 'wires'] : ['func'];
    return baseline[i].func === node.func ? [] : [{ id: node.id, fields }];
  });
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: opening ? 'lk1-zavidovo-pay' : 'lk1-schedule-v1',
    allowedChanges, allowedAdditionIds: added.map(n => n.id) });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract, sha256: digest(candidateBytes) };
}
