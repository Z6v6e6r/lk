import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { ids } from '../../compose_split_create_speed.mjs';

const uid = n => '11111111-1111-4111-8111-' + String(n).padStart(12, '0');
export const productId = '6b98e7e3-5bd3-4e94-9dc3-7723ea52513e';
const profile = { id: uid(1), phone: ['7', '999', '0000001'].join(''), firstName: 'Test' };
const rule = { productId, planKey: 'friendship_two_hours', maxActiveBookings: 4, enforceFrom: '2026-09-01',
  freeGameMinutesPerDay: 120, gameOverageDiscountPercent: 30, groupTrainingDiscountPercent: 50, tournamentDiscountPercent: 50 };
const globals = { subscriptions_lk1_plan_rules: { formatVersion: 1, rules: [rule] },
  vivacrm_access_token: 'fixture', vivacrm_token_expires_at: Date.now() + 300000 };
const global = { get: k => globals[k], set: () => {} }, host = { warn() {}, error() {} };
const day = delta => new Date(Date.now() + delta * 86400000).toISOString().slice(0, 10);

// Execute only the selected pure Function bodies. All I/O nodes are simulated.
export function journey(graph, options = {}) {
  const functions = new Map(), trace = [], effects = [];
  const clock = options.clock ?? Date;
  function run(id, msg) {
    if (!functions.has(id)) functions.set(id, new Function('msg', 'global', 'node', 'env', 'splitCreateTimingCrypto', 'Date',
      graph.find(n => n.id === id).func));
    const out = functions.get(id)(msg, global, host, { get: () => undefined }, crypto, clock);
    if (!out) return null;
    const index = out.findIndex(Boolean);
    assert.ok(index >= 0);
    return [index, out[index]];
  }
  const date = day(2), operationId = 'lk-split-create-synthetic1', paymentRef = 'fixture-original';
  const owned = { subscriptionId: uid(2), clientId: profile.id, productId, purchaseDate: day(-3),
    activationDate: day(-3), expirationDate: day(25), status: 'ACTIVE', visitsLeft: 20,
    hasTypeLimitation: true, availableTypes: [{ id: 1613 }], hasDirectionLimitation: false, hasStudioLimitation: false };
  const subscriptions = { content: [owned], totalElements: 1 };
  const split = { action: 'create', step: 'token', tokenSource: 'cache', paymentMode: 'subscription',
    clientSubscriptionId: uid(2), clientId: uid(1), clientPhone: profile.phone, token: 'fixture',
    userAuthHeader: 'Bearer fixture', operationId, paymentRef, date, fromTime: '12:00', toTime: '13:00',
    timeFrom: date+'T12:00:00+03:00', timeTo: date+'T13:00:00+03:00', studioId: uid(3), roomId: uid(4),
    masterServiceId: uid(5), subServiceIds: [uid(6)], maxClientsCount: 4, spot: 1, shareCount: 4, durationMinutes: 60,
    deadlineAt: new Date(Date.now()+1500000).toISOString(), assembleDeadlineAt: day(1)+'T09:00:00.000Z' };
  const event = { id: uid(7), direction: { id: 4588 }, type: { id: 1613 }, directionId: 4588, typeId: 1613,
    maxClientsCount: 4, studio: { id: uid(3) }, roomId: uid(4), timeFrom: split.timeFrom, timeTo: split.timeTo,
    availableClientSubscriptions: [{ ...owned, clientSubscriptionId: uid(2) }] };
  const booking = { id: uid(8), exerciseId: event.id, clientId: uid(1), exerciseDate: date, count: 1,
    paymentType: 'SUBSCRIPTION', clientSubscriptionId: uid(2), exerciseDirection: event.direction,
    exerciseType: event.type, timeFrom: '12:00:00', timeTo: '13:00:00', isCancelled: false };
  const req = { method: 'POST', originalUrl: '/lk/games/split/create', query: { operationId },
    headers: { authorization: 'Bearer fixture' }, body: { paymentRef, studioName: 'Test', roomName: 'Court',
      createCard: options.legacy ? undefined : { version: 1, isPrivate: true, ratingGame: false, name: 'Forged', gameTitle: 'Game' } } };
  if (options.visibility !== undefined) req.body.createPrivate = options.visibility;
  if (req.body.createCard && options.cardPrivate !== undefined) req.body.createCard.isPrivate = options.cardPrivate;
  let input = { _msgid: 'request', _splitCtx: split, req, statusCode: 200, payload: {access_token:'fixture'} };
  let id = ids.split, row, daily, card;
  const finish = (msg) => ({ status: msg.statusCode, body: msg.payload, effects, trace, row, card, req, run, event, booking });
  for (let hop=0; hop<140; hop++) {
    const [index, out] = run(id, input);
    const msg = Array.isArray(out) ? out[0] : out;
    const ctx = msg._subscriptionBooking, p = msg._subscriptionProduct;
    const step = p?.step || ctx?.step || msg._splitCtx?.step || msg._createCard?.step;
    trace.push([id,index,step]);
    options.observe?.(id, index, step, msg, Array.isArray(out));
    const reply = (m, payload, statusCode=200) => ({ ...m, payload: structuredClone(payload), responseUrl: m.url, statusCode });
    input = msg;
    if (id === ids.card) {
      if (index === 2) return finish(msg);
      if (index === 0) {
        effects.push('insertCard');
        card = options.noInsert && (options.noInsert === 'always' || !msg._createCard.retried)
          ? null : msg.payload[1].$setOnInsert;
        input = reply(msg, options.lostCardAck || !card ? {} : { acknowledged:true, upsertedCount:1, matchedCount:0 });
      } else input = reply(msg,card ? [{_id:card.id}] : []);
      continue;
    }
    if (id === ids.split && index === 5) { id = ids.card; continue; }
    if (id === ids.split && index === 1) return finish(msg);
    if (id === ids.split && index === 3) id = ids.booking;
    else if (id === ids.booking && index === 7) { id = ids.product; continue; }
    else if (id === ids.product && index === 3) { id = 'lk_subscription_product_finish_20260907'; continue; }
    else if (id === 'lk_subscription_product_finish_20260907') { id = ids.booking; continue; }
    else if (id === ids.booking && index === 4) { id = 'lk_subscription_booking_finalize_20260804'; continue; }
    else if (id === 'lk_subscription_booking_finalize_20260804') {
      if (index === 1) return finish(msg);
      id = ids.split; continue;
    } else if (id === ids.booking && index === 6) { id = 'lk_subscription_managed_policy_20260820'; continue; }
    else if (id === 'lk_subscription_managed_policy_20260820') { id = ids.booking; continue; }
    else if (id === ids.product && index === 1) {
      input = reply(msg,[{ _id: msg.payload._id, kind: step==='instance'?'instance':'product', tenantKey:p.tenantKey,
        actorClientId:uid(1), subscriptionId:uid(2), productId, name:'Test' }]); continue;
    } else if (id === ids.booking && index === 1) {
      input = reply(msg, step==='lk1_daily_visit_read'?[daily]:step==='lk1_operation_find' && row?[row]:[]); continue;
    } else if (id === ids.booking && index === 2) {
      row = structuredClone(msg.payload[0]);
      input = reply(msg,{acknowledged:true,insertedId:row._id}); continue;
    } else if (id === ids.booking && index === 3) {
      const [query,update] = msg.payload;
      if (step === 'lk1_daily_visit_claim') daily ??= { ...query, ...update.$setOnInsert };
      else for(const [key,value] of Object.entries(update.$set || {})) {
        const path=key.split('.'), field=path.pop();
        path.reduce((x,k)=>x[k],row)[field]=structuredClone(value);
      }
      const lost = options.lost === step;
      input = reply(msg,{ acknowledged: true, upsertedCount:0, upsertedId:null, matchedCount: lost?0:1, modifiedCount:lost?0:1 }); continue;
    } else assert.equal(index,0,step);
    const data = { ordinary_price_studios:[{id:uid(3)}], ordinary_price_subservices:[{id:uid(6)}],
      ordinary_exact_price:{price:5000}, profile, owned:subscriptions, prospective_subscriptions:subscriptions,
      product_owned_recheck: options.revoked ? {content:[],totalElements:0} : subscriptions,
      exercise:event, exercise_recheck:event, create_exercise:event, booking_create:booking,
      active_bookings:[], history_bookings:options.history ?? [], confirmation_bookings:[booking] };
    assert.ok(Object.hasOwn(data,step),'Unhandled '+step);
    if(msg.method==='POST') effects.push(step);
    if(Array.isArray(out)) {
      const first=reply(out[0],data[step]);
      const second=reply(out[1],step==='prospective_subscriptions'?data.active_bookings:data.ordinary_price_subservices);
      if (options.reverse) {
        assert.equal(run(id,second),null);
        input=first;
      } else {
        assert.equal(run(id,first),null);
        input=second;
      }
    } else input=reply(msg,data[step],msg.method==='POST'?201:200);
  }
  throw Error('unbounded journey');
}
