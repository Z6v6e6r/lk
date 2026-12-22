import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { letoPayment } from '../lib/trkLetoPayment.mjs';
import { piterGrant, grantTarget } from '../lib/trkLetoPiterGrant.mjs';
import { preview } from '../prepare_trk_leto_paid.mjs';
import { booking, evaluators, product } from '../prepare_trk_leto.mjs';
import { preparePiter, piterCoverage } from '../prepare_trk_leto_piter_visit.mjs';

const paid = letoPayment();
const fixtureId = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const actor = fixtureId(1), id = fixtureId(2), transaction = fixtureId(3);
const tenantKey = 'iSkq6G';
const identity = { actorClientId:actor, tenantKey, subscriptionId:id, productId:product, name:'fixture' };
const now = Date.parse('2030-01-03T11:00:00Z');
const right = { subscriptionId:id, product:{id:product}, paymentMethod:'NO_PAYMENT', transactionId:transaction, receipts:[],
  cost:0, status:'ACTIVE', activationDate:'2030-01-02T09:00:00', expirationDate:'2030-01-31', variant:'BY_VISITS',
  visitsTotal:30, visitsLeft:27, appliesTo:'BOOKING', hasStudioLimitation:false, hasTypeLimitation:true, hasDirectionLimitation:true,
  availableDirections:[4588,5550,7291,7608,7610].map(id=>({id})), availableTypes:[839,1013,1613,2349].map(id=>({id})) };
const page = { number:0, totalPages:1, totalElements:1, last:true, content:[right] };
const tx = { id:transaction, client:{id:actor}, organization:{id:paid.seller}, status:'PAID', paymentMethod:'NO_PAYMENT',
  paymentDate:'2030-01-02T08:30:00+03:00', receiptPending:false, receipts:[], transactionFormat:'SUBSCRIPTION',
  sum:680000, discount:680000, toPay:0, deposit:0, possibleDoublePayment:false, transactionRefunds:[], paymentLegs:[],
  products:[{type:'SUBSCRIPTION',count:1,cost:680000,discount:680000,id:product}] };
const pin = crypto.createHash('sha256').update(JSON.stringify(['leto-piter-v1',tenantKey,actor,id,product,transaction,
  Date.parse('2030-01-02T06:00:00Z'),Date.parse('2030-01-31T20:59:59.999Z')])).digest('hex');
const api = piterGrant(paid,crypto,pin,piterCoverage);
const empty = {last:true,number:0,totalPages:0,content:[],totalElements:0};

test('Only the pinned active issue with the original fully discounted transaction can be used', () => {
  const link = api.instance(identity,id,page,now);
  const proof = api.confirm(identity,id,link,tx,now);
  assert(api.valid(proof,identity,id,now));
  assert(!paid.instance(identity,id,page,now));
  assert(!paid.valid(proof,identity,id,now));
  assert(!api.valid(proof,identity,id,now+20000));
  assert(!api.valid(proof,{...identity,actorClientId:fixtureId(9)},id,now));
  assert(!api.instance(identity,id,{...page,last:false},now));
  assert(!api.instance(identity,fixtureId(9),{...page,content:[{...right,subscriptionId:fixtureId(9)}]},now));
  for (const diff of [{status:'FROZEN'},{cost:1},{transactionId:fixtureId(9)},{visitsLeft:0},{availableTypes:[]},
    {expirationDate:'2030-02-01'},{activationDate:'2030-01-02T09:00:01'},{product:{id:fixtureId(8)}},{refunded:true}]) {
    assert(!api.instance(identity,id,{...page,content:[{...right,...diff}]},now));
  }
  for (const diff of [{id:fixtureId(8)},{client:{id:fixtureId(8)}},{organization:{id:fixtureId(8)}},{toPay:1},
    {sellerOrganizationId:fixtureId(9)},{paymentOrganizationId:fixtureId(9)},{merchantOrganizationId:fixtureId(9)},
    {paymentStudio:{organizationId:fixtureId(9)}},{products:[{...tx.products[0],currency:'USD'}]},
    {status:'WAITING'},{transactionRefunds:[{}]},{paymentMethod:'WIDGET'},{paymentLegs:[{}]},{discount:1},
    {products:[{...tx.products[0],refunded:true}]},{products:[{...tx.products[0],id:fixtureId(9)}]}]) {
    assert(!api.confirm(identity,id,link,{...tx,...diff},now));
  }
  const target = {resolutionSource:'SERVER',category:'TOURNAMENT',externalEventTypeId:'viva:direction:5550:type:1013'};
  assert(grantTarget(target));
  for (const diff of [{category:'GAME'},{resolutionSource:'CLIENT'},{externalEventTypeId:'viva:direction:5550:type:839'},
    {externalEventTypeId:'viva:direction:7610:type:2349'},{externalEventTypeId:'viva:direction:5280:type:1013'}]) {
    assert(!grantTarget({...target,...diff}));
  }
});

test('Piter preview, daily lock, Viva method and confirmed booking agree on one visit or 50%',
  { skip: !process.env.TRK_LETO_PITER_SOURCE }, () => {
    const { candidateBytes } = preparePiter(fs.readFileSync(process.env.TRK_LETO_PITER_SOURCE), pin);
    const nodes = new Map(JSON.parse(candidateBytes).map(n => [n.id, n]));
    const rules = JSON.parse(nodes.get(booking[0]).initialize.split('const lk1DesiredPlanRules = ')[1].split(';')[0]);
    const globals = new Map([['subscriptions_lk1_plan_rules', rules], ['vivacrm_access_token', 'synthetic'],
      ['vivacrm_token_expires_at', now + 60000], ['TOURNAMENT_OWNER_API_BASE', 'https://fixture.invalid/api'],
      ['TOURNAMENT_OWNER_INTEGRATION_TOKEN', 'synthetic']]);
    class Clock extends Date {
      constructor(...args) { super(...(args.length ? args : [now])); }
      static now() { return now; }
    }
    const run = (name, msg) => new Function('msg', 'node', 'global', 'env', 'flow', 'context', 'Date',
      'tournamentOwnerUrl', 'preview350Crypto', 'splitCreateTimingCrypto', nodes.get(name).func)(msg, { warn() {}, status() {}, error() {} },
      globals, globals, globals, globals, Clock, { URL }, crypto, crypto);
    const proof = api.confirm(identity, id, api.instance(identity, id, page, now), tx, now);
    const live = { ...right, productId: product, purchaseDate: '2030-01-02', hasTypeLimitation: true,
      hasDirectionLimitation: true, availableDirections: ['5550', '4588', '7291', '7608', '7610'].map(id => ({ id })),
      availableTypes: ['839', '1013', '1613', '2349'].map(id => ({ id })) };
    const exercise = { id: fixtureId(30), studio: { id: fixtureId(80) }, room: { id: fixtureId(31) },
      timeFrom: '2030-01-08T19:30:00+03:00', timeTo: '2030-01-08T21:00:00+03:00',
      type: { id: 1013 }, direction: { id: 5550 }, availableClientSubscriptions: [] };
    const price = { id: fixtureId(32), cost: 200000, type: 'SERVICE', exerciseId: exercise.id };
    for (const direction of [5550,5280,7610,4588]) {
      const current = { ...exercise, direction:{id:direction}, type:{id:direction === 7610 ? 2349 : direction === 4588 ? 1613 : 1013} };
      const ctx = { tenantKey, actorClientId:actor, startedAt:now, step:'metadata', eventCategory:'TOURNAMENT',
        exercise:current, target:{stationId:exercise.studio.id}, requestedIds:[id], subscriptions:{[id]:live}, letoProofs:{} };
      const msg = { _subscriptionPricePreview:ctx, _msgid:'synthetic', statusCode:200,
        payload:[{...identity,kind:'instance',_id:JSON.stringify(['instance',tenantKey,actor,id])}] };
      run(preview,msg);
      for (const payload of [page,tx]) {
        assert.equal(msg.method,'GET');
        Object.assign(msg,{responseUrl:msg.url,statusCode:200,payload});
        run(preview,msg);
      }
      assert.equal(!!ctx.letoProofs[id], direction === 5550);
      if (direction === 5550) continue;
      for (const route of booking) {
        const c = { tenantKey,actorClientId:actor,clientSubscriptionId:id,startedAt:now,caller:'http',action:'book',
          step:'exercise',lk1ProductIdentity:{...identity},letoProof:proof,exerciseId:current.id,operationId:fixtureId(34) };
        const req = { _subscriptionBooking:c, _msgid:'synthetic', req:{headers:{},method:'POST',body:{}},
          statusCode:200, payload:current };
        run(route, req);
        if (c.step === 'lk1_money_owned_subscriptions') {
          Object.assign(req, {statusCode:200,payload:{...page,content:[live]},responseUrl:req.url});
          run(route,req);
        }
        assert.equal(req.statusCode,409);
      }
    }
    for (const mode of ['visit', 'used', 'lost', 'stale']) {
      const prior = mode === 'used' || mode === 'stale' ? [{ id: fixtureId(42), clientSubscriptionId: id,
        paymentType: 'SUBSCRIPTION', exercise: { ...exercise, id: fixtureId(43), direction: { id: 7610 },
          type: { id: 2349 }, timeFrom: '2030-01-08T10:00:00+03:00', timeTo: '2030-01-08T11:00:00+03:00' } }] : [];
      const ctx = { tenantKey, actorClientId: actor, startedAt: now, step: 'next', eventCategory: 'TOURNAMENT',
        target: { startsAt: exercise.timeFrom, durationMinutes: 90, stationId: exercise.studio.id, roomId: exercise.room.id },
        exerciseId: exercise.id, exercise, metadata: { [id]: identity }, catalog: { [product]: 'fixture' },
        requestedIds: [id], pending: [id], quotes: [], letoProofs: { [id]: proof }, basePriceMinor: price.cost,
        priceProductId: price.id, operations: [], activeBookings: [], bookings: prior,
        ruleProductIds: [product], subscriptions: { [id]: live } };
      const request = { _subscriptionPricePreview: ctx, _msgid: 'synthetic' };
      run(preview, request);
      run(evaluators[2], request);
      run(preview, request);
      const [quote] = ctx.quotes;
      assert.deepEqual([quote.status, quote.amountMinor, quote.discountPercent],
        prior.length ? ['AVAILABLE', 100000, 50] : ['AVAILABLE', 0, 100]);
      for (const [index, route] of booking.entries()) {
        const c = { actorClientId: actor, tenantKey, clientSubscriptionId: id, startedAt: now, caller: 'http',
          action: 'book', step: 'exercise', lk1ProductIdentity: { ...identity }, letoProof: proof, exerciseId: exercise.id,
          operationId: fixtureId(34), authHeader: 'Bearer synthetic', expectedTournamentDiscount: {
            basePriceMinor: price.cost, amountMinor: mode === 'stale' ? 0 : quote.amountMinor, productId: price.id,
            startsAt: exercise.timeFrom, durationMinutes: 90, discountPercent: mode === 'stale' ? 100 : quote.discountPercent } };
        const msg = { _subscriptionBooking: c, _msgid: 'synthetic', req: { headers: {}, method: 'POST', body: {} } };
        const update = { acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedCount: 0, upsertedId: null };
        const booked = { id: fixtureId(50), clientId: actor, exerciseId: exercise.id, exercise,
          ...(prior.length ? { paymentType: 'ON_PLACE' } : { paymentType: 'SUBSCRIPTION', clientSubscriptionId: id }) };
        let guard, accepted = false, writes = 0;
        for (let i = 0; i < 45; i++) {
          const selected = mode === 'lost' && accepted ? { ...live, availableDirections: live.availableDirections.slice(1) } : live;
          const responses = { exercise, lk1_money_owned_subscriptions: { ...page, content: [selected] }, lk1_event_tariff: [price],
            lk1_operation_find: [], active_bookings: empty, history_bookings: prior.length ? { ...page, content: prior } : empty,
            lk1_usage_operations: [], lk1_policy_decision: null, operation_insert: { acknowledged: true, insertedId: c.operationKey },
            lk1_free_cancel_booking_gate: [], lk1_daily_visit_claim: update, lk1_daily_visit_read: [guard],
            tournament_admission: { schemaVersion: 1, state: 'ADMITTED', actorClientId: actor, exerciseId: exercise.id,
              requestOperationId: c.operationId, clientSubscriptionId: id, operationId: fixtureId(38) },
            operation_preaccept: update, exercise_recheck: exercise, product_owned_recheck: { ...page, content: [selected] },
            leto_instances: page, leto_transaction: tx, tournament_dispatch_saved: update, booking_create: booked,
            operation_accept: update, confirmation_bookings: { ...page, content: [booked] }, operation_confirm: update,
            tournament_completion: { state: 'COMPLETED', requestOperationId: c.operationId, bookingId: booked.id } };
          const step = c.step;
          assert(Object.hasOwn(responses, step), step);
          if (step === 'operation_preaccept') accepted = true;
          if (step === 'lk1_daily_visit_claim') guard = { ...msg.payload[0], ...msg.payload[1].$setOnInsert };
          if (step === 'booking_create') {
            writes++;
            assert.equal(msg.payload.paymentType, booked.paymentType);
            assert.equal(msg.payload.clientSubscriptionId, booked.clientSubscriptionId);
          }
          Object.assign(msg, { statusCode: 200, payload: responses[step], responseUrl: msg.url });
          if (step === 'lk1_policy_decision') run(evaluators[index], msg);
          run(route, msg);
          if (c.step === step || ['tournament_abort_saved', 'lk1_tournament_payment_products'].includes(c.step)) break;
        }
        assert.equal(writes, ['stale', 'lost'].includes(mode) ? 0 : 1);
        assert.equal(!!guard, !prior.length);
        if (mode === 'visit') {
          assert.deepEqual([msg.payload.state, msg.payload.toPayMinor, msg.payload.subscriptionVisitCount], ['CONFIRMED', 0, 1]);
        } else if (mode === 'used') {
          assert.equal(c.step, 'lk1_tournament_payment_products');
          assert.equal(c.lk1.decision.subscriptionVisitCount, 0);
        } else if (mode === 'stale') assert.equal(msg.statusCode, 409);
        else if (index === 0) assert.equal(c.step, 'tournament_abort_saved');
        else assert.equal(msg.statusCode, 202);
      }
    }
  });
