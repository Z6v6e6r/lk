import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { unpaidEvidenceConflict } from './lk1UnpaidBookingCancellation.mjs';
import { createVivaFetch } from './vivaUserAgent.mjs';

const origin = 'https://api.vivacrm.ru';
const read = { readPreference: 'primary', readConcern: { level: 'majority' }, collation: { locale: 'simple' }, maxTimeMS: 3000 };
const write = { writeConcern: { w: 'majority', j: true }, collation: { locale: 'simple' } };
const check = ok => { if (!ok) throw Error('CUP_TRAINING_OWNER_HOLD'); };
const one = values => {
  const present = values.filter(v => v != null && v !== '');
  check(present.length && present.every(v => v === present[0]));
  return present[0];
};
const identifier = (...values) => {
  const value = one(values);
  check(typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value));
  return value;
};
const phone = v => {
  const digits = String(v ?? '').replace(/\D/g, '');
  check(/^\d{10,15}$/.test(digits));
  return digits.length === 10 ? '7' + digits : digits.replace(/^8(?=\d{10}$)/, '7');
};
const scopeKeys = ['tenantKey', 'actorClientId', 'subscriptionId', 'clientSubscriptionId', 'subscriptionProductId',
  'exerciseId', 'stationId', 'typeId', 'directionId', 'visits', 'quote'];
const scope = s => Object.fromEntries(scopeKeys.map(k => [k, s[k]]));
const attemptKey = s => 'cup-training-v1:' + JSON.stringify([s.tenantKey, s.actorClientId, s.operationId]);
const seatKey = s => 'lk1-training-seat-v1:' + JSON.stringify([s.tenantKey, s.actorClientId.toLowerCase(), s.exerciseId.toLowerCase()]);
const match = (s, entitlementId) => ({ _id: attemptKey(s), seat: seatKey(s), kind: 'CUP_TRAINING_V1',
  operationId: entitlementId, binding: s.binding });
const bookingPath = s => '/api/v1/exercises/' + encodeURIComponent(s.exerciseId) + '/bookings';
const originals = s => bookingPath(s) + '?showCancelled=true&page=0&size=200';
const txPath = id => '/api/v1/transactions/' + encodeURIComponent(id);

// Same envelopes as lk1PaymentProductRows in the Hub. Validate pagination
// at each level, and consider every list when checking tariff uniqueness.
function productRows(value, depth = 0) {
  check(depth < 8);
  if (Array.isArray(value)) return value;
  check(value && typeof value === 'object' && (value.last ?? true) === true && (value.hasNext ?? false) === false
    && (value.first ?? true) === true && (value.number ?? 0) === 0 && (value.page ?? 0) === 0
    && (value.totalPages ?? 1) === 1);
  const keys = ['content', 'items', 'records', 'data', 'payload', 'result', 'services', 'subServices']
    .filter(key => Object.hasOwn(value, key));
  check(keys.length);
  const rows = keys.flatMap(key => productRows(value[key], depth + 1));
  check([value.totalElements, value.totalCount].every(v => v == null || v === rows.length));
  return rows;
}

// Execute the same read-only verification as the existing managed route.
// No HTTP helper below can dispatch a request. A successful booking check
// for a paid order only requests the separate transaction verification.
const replaySource = readFileSync(new URL('../nodered_training_registration_nodes/managed_replay.js', import.meta.url), 'utf8');
const verifyReplay = new Function('ctx', 'msg', 'unpaidEvidenceConflict', 'Date', 'VIVA_API_BASE', `
  const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
  const asArray = x => Array.isArray(x) ? x : [];
  const unwrapRecord = x => x, readGlobal = () => true;
  const isSubscriptionBooking = x => x.paymentMethod === 'SUBSCRIPTION' || x.paymentType === 'SUBSCRIPTION';
  const isInactiveBooking = x => [x, x.exercise].some(r => r && (r.isCancelled || r.cancelled || r.canceled
    || r.archived || r.deleted || r.cancelledAt || r.cancellationDate));
  const lk1Stop = () => null, lk1Finish = () => 'verified';
  const prepareAdminGet = (_, step, path) => ({ step, path });
  const finishConfirmed = () => {}, OUTPUT_FINAL = 'settled', emit = value => value;
  ${replaySource}
`);
function replay(s, bookingId, page, tx, now) {
  const path = originals(s);
  const ctx = { step: 'lk1_managed_training_replay_booking', exerciseId: s.exerciseId, confirmedBookingId: bookingId,
    actorClientId: s.actorClientId, clientSubscriptionId: s.clientSubscriptionId, levelManaged: { visits: s.visits },
    lk1: { target: { stationId: s.stationId, startsAt: s.quote.startsAt }, decision: { subscriptionVisitCount: s.visits },
      checkout: tx?.checkout, transactionIntent: tx?.intent } };
  const verify = (suffix, payload) => verifyReplay(ctx, { statusCode: 200, method: 'GET', url: origin + suffix,
    responseUrl: origin + suffix, payload }, unpaidEvidenceConflict, { now, parse: Date.parse }, origin);
  const result = verify(path, page);
  if (!tx) { check(result === 'verified'); return 'CONFIRMED'; }
  check(result?.step === 'lk1_managed_training_replay_transaction' && result.path === txPath(tx.checkout.transactionId));
  ctx.step = result.step;
  const status = verify(result.path, tx.data);
  check(status === 'settled' || status === 'verified');
  if (status === 'settled') {
    check(one([tx.data.paidAmountMinor, tx.data.paidAmount]) === s.quote.amountMinor);
    return 'CONFIRMED';
  }
  return 'AWAITING_PAYMENT';
}

// A host can transfer one exact cohort/quote to this continuation. It must
// already have fenced its public writer. No token, grant or target from HTTP.
export function createTrainingBookingOwner({ db, assignment, adminFetch, vivaFetch, readReconciliation, now = Date.now }) {
  check(assignment?.owner === 'CUP' && assignment.exclusive === true && assignment.legacyFenced === true
    && typeof assignment.epoch === 'string' && /^[A-Za-z0-9._:-]{3,120}$/.test(assignment.epoch)
    && typeof adminFetch === 'function' && typeof vivaFetch === 'function');
  const pin = structuredClone(assignment);
  const ops = db.collection('lk_subscription_daily_booking_ops');
  const admin = createVivaFetch(adminFetch), user = createVivaFetch(vivaFetch);
  const at = () => new Date(now()).toISOString();
  const live = (s, deadline) => {
    check(isDeepStrictEqual(pin.target, scope(s)) && s.originalOnly !== true && s.until > now()
      && Date.parse(pin.expiresAt) > now() && Date.parse(s.quote.startsAt) > now() && deadline > now());
  };
  async function request(path, { body, authorization, deadline } = {}) {
    const url = origin + path;
    const method = body === undefined ? 'GET' : 'POST';
    const headers = { accept: 'application/json' };
    if (authorization) headers.authorization = authorization;
    if (body) headers['content-type'] = 'application/json';
    const timeout = Math.min(4500, (deadline ?? now() + 4500) - now());
    check(timeout > 0);
    const response = await (authorization ? user : admin)(url, { method, headers, redirect: 'error',
      signal: AbortSignal.timeout(timeout), cache: 'no-store', ...(body ? { body: JSON.stringify(body) } : {}) });
    check(response.url === url && !response.redirected && (response.status === 200 || (body && response.status === 201))
      && /^application\/json\b/i.test(response.headers.get('content-type')));
    return response.json();
  }
  async function conflicts(s) {
    const daily = [s.tenantKey, s.clientSubscriptionId, s.date].join(':');
    const keys = ['lk1-product:' + JSON.stringify([s.tenantKey, s.actorClientId, s.operationId]),
      'lk1-daily-visit:' + JSON.stringify([s.tenantKey, s.clientSubscriptionId.toLowerCase(), s.date]),
      daily, daily + ':group_training', daily + ':' + s.exerciseId,
      ...['managed', 'managed-dev'].map(prefix =>
        [prefix, s.tenantKey, s.clientSubscriptionId, s.exerciseId, 'BOOK_GROUP_TRAINING'].join(':'))];
    check(!await ops.findOne({ $or: [
      { _id: { $in: keys } },
      { tenantKey: s.tenantKey, actorClientId: s.actorClientId, exerciseId: s.exerciseId },
      { kind: 'TRAINING_REGISTRATION_ADMISSION', 'identity.providerClientId': s.actorClientId,
        'request.preparation.target.providerExerciseId': s.exerciseId },
    ] }, { ...read, projection: { _id: 1 } }));
  }
  async function owned(s) {
    check(await ops.findOne({ _id: seatKey(s), kind: 'CUP_TRAINING_SEAT_V1', ownerOperationKey: attemptKey(s),
      ownerBinding: s.binding }, read));
  }
  async function profile(s, authorization) {
    check(typeof authorization === 'string' && authorization.startsWith('Bearer '));
    const data = await request('/end-user/api/v1/' + s.tenantKey + '/profile', { authorization });
    check(identifier(data.id, data.clientId, data.data?.id, data.data?.clientId) === s.actorClientId);
    return one([data.phone, data.phoneNumber, data.data?.phone, data.data?.phoneNumber].filter(v => v != null).map(phone));
  }
  async function roster(s) {
    const page = await request(originals(s));
    const rows = Array.isArray(page) ? page : page.content;
    check(Array.isArray(rows) && rows.length < 200 && (Array.isArray(page) || (page.number === 0 && page.last === true
      && page.totalElements === rows.length && (page.totalPages ?? 1) === 1 && (page.hasNext ?? false) === false)));
    return rows;
  }
  async function booking(s, bookingId) {
    const rows = await roster(s);
    const page = rows;
    const same = rows.filter(r => [r.id, r.bookingId, r.uuid].includes(bookingId));
    check(same.length === 1);
    const [b] = same;
    check(identifier(b.id, b.bookingId, b.uuid) === bookingId
      && identifier(b.clientId, b.client?.id, b.client?.uuid, b.client?.clientId, b.playerId, b.userId) === s.actorClientId
      && identifier(s.exerciseId, b.exerciseId, b.exercise?.id, b.exercise?.uuid, b.eventId, b.vivaExerciseId) === s.exerciseId
      && identifier(s.stationId, b.studioId, b.studio?.id) === s.stationId
      && [b.status, b.state, b.bookingStatus].every(v => v == null || v === 'ACTIVE')
      && !b.archived && !b.deleted && !b.isCancelled && !b.cancelled && !b.canceled && !b.cancelledAt && !b.cancellationDate
      && [b.cancelled, b.isCancelled, b.canceled].some(v => v === false)
      && !b.cancellationReason && !b.canceledAt && !b.waitlist && !b.waitingList
      && !b.exercise?.cancelled && !b.exercise?.isCancelled && !b.exercise?.canceled && !b.exercise?.archived
      && !b.exercise?.cancellationReason && !b.exercise?.cancelledAt && !b.exercise?.cancellationDate
      && [b.exercise?.state, b.exercise?.status].every(v => v == null || ['ACTIVE','CONFIRMED','SCHEDULED'].includes(v))
      && (b.isSubscriptionBooking == null || b.isSubscriptionBooking === Boolean(s.visits))
      && (b.pendingPayments === undefined || (Array.isArray(b.pendingPayments) && !b.pendingPayments.length))
      && one([b.paymentType, b.paymentMethod]) === (s.visits ? 'SUBSCRIPTION' : 'ON_PLACE'));
    return { page, b };
  }
  return {
    async authorize({ signed: s, authorization, event }) {
      live(s, s.until);
      await conflicts(s);
      const capacity = one([event.maxClientsCount, event.maxClients, event.capacity]);
      const rows = await roster(s);
      // The inclusive roster may contain cancelled rows. Do not promise their
      // seats or use an incomplete roster to infer the absence of a booking.
      check(Number.isSafeInteger(capacity) && capacity > rows.length && !event.full && !event.waitlist
        && [event.freePlaces, event.availablePlaces].every(v => v == null || (Number.isSafeInteger(v) && v > 0))
        && rows.every(b => identifier(b.clientId, b.client?.id, b.client?.uuid, b.client?.clientId, b.playerId, b.userId)
          .toLowerCase() !== s.actorClientId.toLowerCase()));
      await profile(s, authorization);
      live(s, s.until);
      return { ...scope(s), binding: s.binding, operationId: s.operationId, owner: 'CUP', exclusive: true,
        available: true, existingBooking: false, observedAt: at(), epoch: pin.epoch };
    },
    async book({ signed: s, authorization, intent, deadline }) {
      live(s, deadline);
      check(intent.epoch === pin.epoch && intent.binding === s.binding && intent.operationId === s.operationId
        && isDeepStrictEqual(scope(intent), scope(s)));
      const original = { ...match(s, intent.entitlementId), phase: 'DISPATCHED', providerIntent: intent };
      const save = async (before, fields) => {
        const ack = await ops.updateOne({ ...original, ...before }, { $set: fields }, write);
        check(ack.acknowledged && ack.matchedCount === 1 && ack.modifiedCount === 1);
      };
      const actorPhone = await profile(s, authorization);
      await conflicts(s);
      await owned(s);
      live(s, deadline);
      const attempted = at();
      await save({ provider: { $exists: false } }, { provider: { upstreamAttemptedAt: attempted } });
      live(s, deadline);
      const created = await request(bookingPath(s), { deadline, body: { clientId: s.actorClientId, phone: '+' + actorPhone,
        ...(s.visits ? { paymentType: 'SUBSCRIPTION', clientSubscriptionId: s.clientSubscriptionId } : { paymentType: 'ON_PLACE' }),
        customFields: [] } });
      const bookingId = identifier(created.id, created.bookingId, created.uuid);
      await save({ 'provider.upstreamAttemptedAt': attempted, 'provider.upstreamBookingId': { $exists: false } },
        { 'provider.upstreamBookingId': bookingId });
      const { b, page } = await booking(s, bookingId);
      if (!s.quote.amountMinor) replay(s, bookingId, page, null, now);
      else {
        check(!s.visits && !b.transactionId && !b.transaction && !b.transactionStatus && !b.paymentLink && !b.paymentUrl
          && !b.cardPaymentInfo && !b.cardPaymentStatus && !b.subscriptionId && !b.clientSubscriptionId
          && !b.clientSubscription && !b.subscription && !b.clientSubId && !b.visitConfirmed
          && !unpaidEvidenceConflict(b, { toPayMinor: s.quote.amountMinor }, { booking: true }));
      }
      await save({ 'provider.upstreamBookingId': bookingId, 'provider.bookingId': { $exists: false } }, { 'provider.bookingId': bookingId });
      if (!s.quote.amountMinor) return;
      live(s, deadline);
      const products = await request('/api/v1/products/available/by-booking', { deadline,
        body: { bookingIds: [bookingId], clientId: s.actorClientId, studioId: s.stationId } });
      const items = productRows(products);
      check(items.length < 200);
      const candidates = items.filter(p => [p.id, p.productId].includes(s.quote.productId));
      const [product] = candidates;
      check(candidates.length === 1 && identifier(product.id, product.productId) === s.quote.productId
        && one([product.type, product.productType]) === 'SERVICE'
        && one([product.cost, product.price, product.amount]) === s.quote.basePriceMinor);
      check(await profile(s, authorization) === actorPhone);
      await owned(s);
      await conflicts(s);
      live(s, deadline);
      const payment = { bookingId, actorClientId: s.actorClientId, studioId: s.stationId, productId: s.quote.productId,
        productType: 'SERVICE', baseMinor: s.quote.basePriceMinor, chargeMinor: s.quote.amountMinor,
        discountMinor: s.quote.basePriceMinor - s.quote.amountMinor };
      await save({ 'provider.bookingId': bookingId, 'provider.transactionAttemptedAt': { $exists: false } },
        { 'provider.transactionAttemptedAt': at(), 'provider.transactionIntent': payment });
      live(s, deadline);
      const tx = await request('/api/v1/transactions', { deadline, body: { clientPhone: actorPhone, paymentMethod: 'SMS',
        products: [{ id: payment.productId, type: 'SERVICE', count: 1, bookingIds: [bookingId], customAmount: null,
          discount: payment.discountMinor }], studioId: s.stationId, offlineTillId: null, deposit: 0,
        discountReason: 'Скидка по правилам подписки на групповое занятие' } });
      const transactionId = identifier(tx.id, tx.transactionId);
      await save({ 'provider.transactionIntent': payment, 'provider.transactionId': { $exists: false } },
        { 'provider.transactionId': transactionId });
    },
    async readOriginal({ signed: s, entitlementId }) {
      const row = await ops.findOne(match(s, entitlementId), read);
      const p = row?.provider, intent = row?.providerIntent;
      check(row && isDeepStrictEqual(pin.target, scope(s)));
      await owned(s);
      // A missing booking, a timeout or a cancellation flag alone cannot
      // return units. Only the fenced original custodian can attest closure.
      if (readReconciliation) {
        const proof = await readReconciliation({ signed: structuredClone(s), entitlementId, epoch: pin.epoch });
        if (proof != null) {
          const { receipt: r } = proof;
          check(proof.epoch === pin.epoch && r?.dispatchFenced === true && r.binding === s.binding
            && r.entitlementId === entitlementId && r.operationId === s.operationId
            && isDeepStrictEqual(scope(r), scope(s)) && (!intent || intent.epoch === pin.epoch));
          if (r.state === 'REJECTED') {
            check(r.noEffect === true && r.bookingId === null && r.transactionId === null
              && p === undefined);
          } else {
            check(r.state === 'CANCELLED' && r.noOutstandingPayment === true && r.returnVerified === true
              && p?.upstreamAttemptedAt && p.upstreamBookingId === identifier(r.bookingId, p.bookingId)
              && r.bookingId === p.upstreamBookingId && (s.quote.amountMinor
                ? p.transactionAttemptedAt && identifier(p.transactionId) === r.transactionId
                  && r.paymentClosed === true && r.paymentReconciled === true
                : !p.transactionAttemptedAt && !p.transactionId && r.transactionId === null));
          }
          return r;
        }
      }
      const bookingId = identifier(p?.upstreamBookingId, p?.bookingId);
      check(intent?.binding === s.binding && intent.epoch === pin.epoch && intent.entitlementId === entitlementId
        && isDeepStrictEqual(scope(intent), scope(s)) && isDeepStrictEqual(pin.target, scope(s))
        && p?.upstreamAttemptedAt && p.upstreamBookingId === bookingId
        && (!s.quote.amountMinor || p.bookingId === bookingId));
      const { page } = await booking(s, bookingId);
      let tx;
      if (s.quote.amountMinor) {
        const payment = p.transactionIntent;
        check(p.transactionAttemptedAt && payment?.bookingId === bookingId && payment.actorClientId === s.actorClientId
          && payment.studioId === s.stationId && payment.productId === s.quote.productId && payment.chargeMinor === s.quote.amountMinor
          && payment.baseMinor === s.quote.basePriceMinor && payment.discountMinor === payment.baseMinor - payment.chargeMinor);
        const transactionId = identifier(p.transactionId);
        const data = await request(txPath(transactionId));
        const links = [data, data.cardPaymentInfo, data.cardPaymentStatus].flatMap(v => [v?.paymentUrl, v?.paymentLink]);
        const paymentUrl = links.some(Boolean) ? one(links) : null;
        tx = { data, intent: payment, checkout: { transactionId, paymentUrl, toPayMinor: payment.chargeMinor } };
      } else check(!p.transactionAttemptedAt && !p.transactionId && !p.transactionIntent);
      const state = replay(s, bookingId, page, tx, now);
      const settled = state === 'CONFIRMED';
      const amountMinor = s.quote.amountMinor;
      return { ...scope(s), binding: s.binding, operationId: s.operationId, entitlementId, bookingId,
        transactionId: p.transactionId ?? null, verified: true, complete: true, observedAt: at(), currency: 'RUB',
        amountMinor, paidAmountMinor: settled ? amountMinor : 0, settled, state,
        transaction: !tx ? null : { id: p.transactionId, bookingId, clientId: s.actorClientId,
          currency: 'RUB', status: settled ? 'PAID' : 'UNPAID', toPayMinor: settled ? 0 : amountMinor,
          paidAmountMinor: settled ? amountMinor : 0, paymentDueDate: tx.data.paymentDueDate,
          paymentUrl: settled ? null : tx.checkout.paymentUrl } };
    },
  };
}
