import { createHash } from 'node:crypto';
import { openingRoute, openingVerify } from './zavidovoPayment.mjs';
import { invoiceLookup } from './zavidovoInvoiceLookup.mjs';
import { zavidovoPeriod } from '../../src/utils/zavidovoBooking.ts';
import { courtRoute, courtVerify, scheduleSlot, scheduleInvoice, scheduleBooking, scheduleOperation } from './scheduleCheckout.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const deployed = '571b96b2a876036ead44ab7b8a832b93d35f0c78945be3fd12baa60a014388dc';

function once(source, marker, replacement) {
  if (source.split(marker).length !== 2) throw Error('Checkout source drift');
  return source.replace(marker, () => replacement);
}

function capability(msg, env) {
  const ready = env.get('LK1_BOOKED_OPERATION_OWNER_TENANT_KEY') === 'iSkq6G'
    && !!env.get('VIVA_SERVICE_USERNAME') && !!env.get('VIVA_SERVICE_PASSWORD');
  return { req: msg.req, res: msg.res, statusCode: ready ? 200 : 503,
    headers: { 'Cache-Control': 'no-store' }, payload: { checkoutClient: 2,
      schedulePaymentVersion: ready && msg.req?.query?.checkoutClient === '2' ? 1 : null } };
}

// Use the same authenticated profile, reservation pagination, overlap checks,
// quota and uncertainty hold as the opening resolver. Only the tariff differs.
export function courtLookupSource() {
  const source = invoiceLookup.toString();
  const start = source.indexOf('      || zavidovoPeriod(');
  const end = source.indexOf("    if (!allow('all'", start);
  if (start < 0 || end < start || !source.slice(start, end).includes('zavidovoOpeningAmount')) throw Error('Resolver drift');
  let text = source.slice(0, start) + `      || zavidovoPeriod(p.studioId, p.from.slice(0, 10)) !== 'ordinary') return blocked();
    const durationMinutes = (Date.parse(p.to) - Date.parse(p.from)) / 60000;
    if (!Number.isSafeInteger(durationMinutes) || durationMinutes <= 0 || durationMinutes > 1440
      || durationMinutes % 30 || Date.parse(p.from) <= Date.now()
      || !Number.isSafeInteger(p.amountMinor) || p.amountMinor <= 0) return blocked();
    const amount = p.amountMinor / 100;
    ctx.booking = { studioId: p.studioId, roomId: p.roomId, timeFromIso: p.from, timeToIso: p.to,
      date: p.from.slice(0, 10), timeFrom: p.from.slice(11, 16), timeTo: p.to.slice(11, 16), durationMinutes };
` + source.slice(end);
  text = once(text, 'const row = { organizer:', "const row = { settings: { payMode: 'self' }, organizer:");
  text = once(text, 'openingInvoice(row, p, true)', 'scheduleInvoice(row, p, true)');
  text = once(text, 'amountMinor: p.sum,', 'amountMinor: p.sum - (p.discount ?? 0),');
  return [zavidovoPeriod, scheduleSlot, scheduleInvoice].join('\n') + '\ntry {return (' + text
    + ')(msg,env,global,context);} catch {return [null,{req:msg.req,res:msg.res,statusCode:503,'
    + 'headers:{"Cache-Control":"no-store"},payload:{state:"UNKNOWN"}}];}';
}

export function composeScheduleCheckout(liveBytes) {
  if (sha(liveBytes) !== deployed) throw Error('Schedule gateway baseline drift');
  const graph = JSON.parse(liveBytes);
  const byId = id => graph.find(n => n.id === id);
  const entry = byId('e656cff36a8cd210'), check = byId('lk1_schedule_v1_verify');
  const z = entry.z, response = 'ae5ee70de15fe66e';
  const intercept = (n, original, next, helpers) => {
    const marker = 'return (' + original.toString() + ')(msg,';
    n.func = once(n.func, marker, [...helpers, original].join('\n') + '\nreturn (' + next.toString() + ')(msg,');
  };
  intercept(entry, openingRoute, courtRoute, [scheduleSlot]);
  intercept(check, openingVerify, courtVerify, [scheduleSlot, scheduleInvoice, scheduleBooking, scheduleOperation]);
  if (check.outputs !== 7 || check.wires.length !== 7) throw Error('Unexpected checkout wiring');
  check.wires.push(['schedule_operation']);
  check.outputs++;
  const ack = byId('lk1_schedule_v1_ack');
  // A repeated draft must pass the same fresh Viva checks, match the immutable id/ref and
  // be read back by the client. Never overwrite an existing payment or republish a paid game.
  ack.func = once(ack.func, '|| msg.payload.upsertedCount !== 1)',
    '|| (msg.payload.upsertedCount !== 1 && !(msg._scheduleRechecked === true && msg.payload.matchedCount === 1)))');
  const added = [];
  const add = (id, settings, wires) => added.push({ id, z, name: id, x: 1180, y: 4300 + 60 * added.length, ...settings, wires });
  const fn = { type: 'function', timeout: '', initialize: '', finalize: '', libs: [], noerr: 0 };
  const input = { type: 'http in', upload: false, swaggerDoc: '' };
  add('schedule_operation', { type: 'mongodb4', clientNode: byId('lk1_schedule_v1_find').clientNode, mode: 'collection',
    collection: 'lk_subscription_daily_booking_ops', operation: 'find', output: 'toArray', maxTimeMS: '5000', handleDocId: false }, [[check.id]]);
  add('schedule_operation_fail', { type: 'catch', scope: ['schedule_operation'], uncaught: false }, [['lk1_schedule_v1_error']]);
  add('schedule_ready_in', { ...input, method: 'get', url: '/lk/games/checkout/capabilities' }, [['schedule_ready']]);
  add('schedule_ready', { ...fn, func: 'return (' + capability.toString() + ')(msg,env);', outputs: 1 }, [[response]]);
  add('schedule_lookup_in', { ...input, method: 'post', url: '/lk/games/checkout/resolve' }, [['schedule_lookup']]);
  add('schedule_lookup', { ...fn, func: courtLookupSource(), outputs: 2 }, [['schedule_lookup_http'], [response]]);
  add('schedule_lookup_http', { type: 'http request', method: 'use', ret: 'obj', paytoqs: 'ignore',
    url: '', headers: [], senderr: true }, [['schedule_lookup']]);
  add('schedule_lookup_fail', { type: 'catch', scope: ['schedule_lookup_http'], uncaught: false }, [['schedule_lookup']]);
  for (const n of [entry, check, ack, ...added]) {
    if (n.type === 'function') new Function('msg', 'global', 'env', 'node', 'context', n.func);
  }
  const candidateBytes = Buffer.from(JSON.stringify([...graph, ...added], null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'lk1-schedule-checkout',
    allowedChanges: [{ id: entry.id, fields: ['func'] }, { id: ack.id, fields: ['func'] }, { id: check.id, fields: ['func', 'outputs', 'wires'] }],
    allowedAdditionIds: added.map(n => n.id) });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}
