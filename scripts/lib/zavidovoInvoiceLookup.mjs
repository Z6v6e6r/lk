import { createHash } from 'node:crypto';
import { zavidovoPeriod, zavidovoCourt, zavidovoOpeningAmount } from '../../src/utils/zavidovoBooking.ts';
import { openingHelpers, openingInvoice } from './zavidovoPayment.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';

// A read-only transaction resolver. Nothing from the caller selects a Viva
// client or transaction. Profile, active bookings and invoice are read in order.
export function invoiceLookup(msg, env, global, context) {
  const reply = (statusCode, state, details) => [null, {
    req: msg.req, res: msg.res, statusCode,
    headers: { 'Cache-Control': 'private, no-store', 'Content-Type': 'application/json' },
    payload: { state, ...details },
  }];
  const unknown = () => reply(503, 'UNKNOWN');
  const blocked = () => reply(409, 'BLOCKED');
  const valid = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
  // Synchronous node-local circuit limits. Only verified actors occupy
  // individual buckets. Never keep session credentials, invoices or URLs.
  const allow = (bucket, limit) => {
    const now = Date.now();
    const counts = (context.get('quota') || []).filter(x => x.until > now);
    let entry = counts.find(x => x.bucket === bucket);
    if (!entry) {
      entry = { bucket, until: now + 60000, count: 0 };
      counts.push(entry);
    }
    if (entry.count >= limit) return false;
    entry.count++;
    context.set('quota', counts);
    return true;
  };
  const api = 'https://api.vivacrm.ru';
  const tenant = 'iSkq6G';
  const ctx = msg._zavLookup || {};
  const request = (step, url, headers, body) => {
    ctx.step = step;
    return [{ req: msg.req, res: msg.res, _zavLookup: ctx, method: body ? 'POST' : 'GET',
      url, headers, payload: body, requestTimeout: 7000, followRedirects: false, maxRedirects: 0 }, null];
  };
  const fetchAdmin = (step, path) => request(step, api + '/api/v1/' + path,
    { Authorization: 'Bearer ' + ctx.token, Accept: 'application/json' });
  const bookings = () => fetchAdmin('bookings', 'clients/' + ctx.actor + '/bookings?size=1000&page=' + ctx.page);
  const p = msg.payload;
  if (msg.error || env.get('LK1_BOOKED_OPERATION_OWNER_TENANT_KEY') !== tenant) return unknown();
  if (!ctx.step) {
    const auth = msg.req?.headers?.authorization;
    if (!/^Bearer [^\s]{8,8192}$/.test(auth || '')) return reply(401, 'UNKNOWN');
    const iso = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:(00|30):00\+03:00$/.test(value);
    if (!valid(p?.clientId) || !iso(p?.from) || !iso(p?.to) || !valid(p.roomId) || !valid(p.studioId)
      || zavidovoPeriod(p.studioId, p.from.slice(0, 10)) !== 'opening' || !zavidovoCourt(p.roomId)) return blocked();
    const date = p.from.slice(0, 10), timeFrom = p.from.slice(11, 16), timeTo = p.to.slice(11, 16);
    const amount = zavidovoOpeningAmount(timeFrom, timeTo);
    if (!amount || Date.parse(p.to) - Date.parse(p.from) !== amount * 3600 || Date.parse(p.from) <= Date.now()) return blocked();
    ctx.booking = { studioId: p.studioId, roomId: p.roomId, timeFromIso: p.from, timeToIso: p.to,
      date, timeFrom, timeTo, durationMinutes: amount * 60 / 1000 };
    if (!allow('all', 180)) return reply(429, 'UNKNOWN');
    ctx.preflight = p.preflight === true;
    ctx.expected = p.clientId;
    ctx.amount = amount;
    ctx.started = Date.now();
    return request('profile', api + '/end-user/api/v1/' + tenant + '/profile',
      { Authorization: auth, Accept: 'application/json' });
  }
  if (msg.statusCode !== 200 || !p || Date.now() - ctx.started > 20000) return unknown();
  if (ctx.step === 'profile') {
    ctx.actor = (p.data || p).id;
    if (!valid(ctx.actor) || ctx.actor !== ctx.expected) return unknown();
    if (!allow('actor-' + ctx.actor, 16)) return reply(429, 'UNKNOWN');
    ctx.page = 0;
    ctx.ids = [];
    const token = global.get('vivacrm_access_token');
    if (token && Number(global.get('vivacrm_token_expires_at')) > Date.now() + 30000) {
      ctx.token = token;
      return bookings();
    }
    const username = env.get('VIVA_SERVICE_USERNAME'), password = env.get('VIVA_SERVICE_PASSWORD');
    if (!username || !password) return unknown();
    const body = Object.entries({ grant_type: 'password', client_id: env.get('VIVA_SERVICE_CLIENT_ID') || 'React-auth-dev',
      username, password }).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
    return request('token', 'https://kc.vivacrm.ru/realms/prod/protocol/openid-connect/token',
      { 'Content-Type': 'application/x-www-form-urlencoded' }, body);
  }
  if (ctx.step === 'token') {
    if (typeof p.access_token !== 'string' || !p.access_token) return unknown();
    ctx.token = p.access_token;
    return bookings();
  }
  const b = ctx.booking;
  if (ctx.step === 'bookings') {
    if (p.number !== ctx.page || !Number.isSafeInteger(p.totalElements) || p.totalElements < 0
      || !Number.isSafeInteger(p.totalPages) || p.totalPages < 0 || p.totalPages > 5
      || !Array.isArray(p.content) || p.content.length > 1000
      || p.last !== (ctx.page + 1 >= p.totalPages) || (ctx.page && (ctx.total !== p.totalElements
        || ctx.pages !== p.totalPages))) return unknown();
    ctx.total = p.totalElements;
    ctx.pages = p.totalPages;
    if (!p.content.length && (p.totalElements || !p.last)) return unknown();
    const seen = new Set(ctx.ids);
    for (const y of p.content) {
      if (!valid(y?.id) || seen.has(y.id) || !valid(y.studio?.id) || y.client?.id !== ctx.actor) return unknown();
      seen.add(y.id);
      if (y.studio.id !== b.studioId || y.isCancelled === true || y.cancelled === true) continue;
      const duration = /^PT(?:(\d+)H)?(?:(\d+)M)?$/.exec(y.exerciseDuration);
      const minutes = duration && Number(duration[1] || 0) * 60 + (duration ? Number(duration[2] || 0) : 0);
      const start = Date.parse(y.exerciseDate);
      if (!minutes || !Number.isFinite(start) || y.isCancelled !== false || y.cancelledAt || y.cancellationDate) return unknown();
      if (start >= Date.parse(b.timeToIso) || start + minutes * 60000 <= Date.parse(b.timeFromIso)) continue;
      if (ctx.transaction || y.room?.id !== b.roomId || start !== Date.parse(b.timeFromIso)
        || minutes !== b.durationMinutes || !valid(y.transactionId) || !valid(y.exerciseId)
        || y.paymentType !== 'RESERVED') return blocked();
      b.bookingIds = [y.id];
      b.exerciseId = y.exerciseId;
      ctx.transaction = y.transactionId;
    }
    if (!p.last) { ctx.ids = Array.from(seen); ctx.page++; return bookings(); }
    if (seen.size !== ctx.total) return unknown();
    if (!ctx.transaction) {
      if (!ctx.preflight) return reply(200, 'PENDING');
      // Serialize concurrent preflights across browsers on this single
      // Node-RED instance while Viva publishes the booking. Reads still work.
      const now = Date.now(), start = Date.parse(b.timeFromIso), end = Date.parse(b.timeToIso);
      const holds = (context.get('holds') || []).filter(h => h.until > now);
      if (holds.some(h => h.actor === ctx.actor && h.start < end && h.end > start)) {
        return reply(200, 'PENDING');
      }
      holds.push({ actor: ctx.actor, start, end, until: now + 120000 });
      context.set('holds', holds);
      return reply(200, 'CLEAR', { checkedAt: ctx.started });
    }
    return fetchAdmin('transaction', 'transactions/' + ctx.transaction);
  }
  if (ctx.step !== 'transaction') return unknown();
  const paymentUrl = p.cardPaymentInfo?.paymentUrl;
  const row = { organizer: { id: ctx.actor }, booking: b,
    payment: { amount: ctx.amount, paymentUrl, transactionId: ctx.transaction } };
  if (!openingInvoice(row, p, true) || !Number.isFinite(Date.parse(p.createDate))) return blocked();
  return reply(200, 'READY', { transactionId: ctx.transaction, bookingId: b.bookingIds[0], exerciseId: b.exerciseId,
    amountMinor: p.sum, paymentUrl, paymentDueDate: p.paymentDueDate, createdAt: Date.parse(p.createDate) });
}

export function composeInvoiceLookup(liveBytes) {
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  if (digest(liveBytes) !== 'a3975d5864e4c0570e66b2599998d92d3a20957c13f672749e5760381c0fab0c') throw Error('Lookup baseline drift');
  const graph = JSON.parse(liveBytes);
  const url = '/lk/games/checkout/zavidovo/resolve';
  if (graph.some(n => n.url === url)) throw Error('Duplicate lookup');
  const z = graph.find(n => n.id === 'lk1_schedule_v1_ready').z;
  const added = [];
  const add = (id, settings, wires) => added.push({ id, z, name: id, x: 990, y: 4300 + 60 * added.length, ...settings, wires });
  const failure = 'return [null,{req:msg.req,res:msg.res,statusCode:503,headers:{"Cache-Control":"no-store"},payload:{state:"UNKNOWN"}}];';
  const func = openingHelpers + '\ntry {return (' + invoiceLookup.toString() + ')(msg,env,global,context);}catch{'+ failure +'}';
  new Function('msg', 'env', 'global', func);
  add('zav_resolve_in', { type: 'http in', method: 'post', url, upload: false, swaggerDoc: '' }, [['zav_resolve']]);
  add('zav_resolve', { type: 'function', func, outputs: 2, timeout: '', initialize: '', finalize: '', libs: [], noerr: 0 },
    [['zav_resolve_http'], ['ae5ee70de15fe66e']]);
  add('zav_resolve_http', { type: 'http request', method: 'use', ret: 'obj', paytoqs: 'ignore',
    url: '', headers: [], senderr: true }, [['zav_resolve']]);
  add('zav_resolve_fail', { type: 'catch', scope: ['zav_resolve_http'], uncaught: false }, [['zav_resolve']]);
  const candidateBytes = Buffer.from(JSON.stringify([...graph, ...added], null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'lk1-zavidovo-resolve',
    allowedChanges: [], allowedAdditionIds: added.map(n => n.id) });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract, sha256: digest(candidateBytes) };
}
