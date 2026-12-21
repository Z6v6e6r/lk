// Port order is provider HTTP, Mongo find, Mongo updateOne, Mongo insertOne, HTTP response.
const op = msg._raBoostPurchase;
const origin = op?.origin ?? msg.req?.headers?.origin;
const knownOrigin = ['https://padlhub.ru', 'https://www.padlhub.ru'].includes(origin);
const output = (port, data) => Array.from({ length: 5 }, (_, i) => port === i ? data : null);
const response = (statusCode, payload) => output(4, {
  req: msg.req, res: msg.res, _msgid: msg._msgid, statusCode,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Origin',
    ...(knownOrigin ? { 'Access-Control-Allow-Origin': origin } : {}) },
  payload,
});
const reject = (status, code) => response(status, { code, providerAttempted: false });
const unknown = () => response(503, { code: 'RA_BOOST_PROVIDER_UNKNOWN' });
const envelope = (state, payload) => ({ req: msg.req, res: msg.res, _msgid: msg._msgid,
  _raBoostPurchase: state, payload });
const transport = (state, phase, path, method = 'GET', body, admin = false) => {
  const credential = admin ? global.get('vivacrm_access_token') : null;
  const authorization = admin ? 'Bearer ' + credential : state.authorization;
  if (!rbBearer.test(authorization) || (admin && (typeof credential !== 'string'
    || !(Number(global.get('vivacrm_token_expires_at')) > Date.now() + 12000)))) {
    if (state.claimed) return release(state, 503, 'RA_BOOST_CHECKOUT_UNAVAILABLE');
    return state.orderId ? unknown() : reject(503, 'RA_BOOST_CHECKOUT_UNAVAILABLE');
  }
  const url = rbViva + path;
  return output(0, { ...envelope({ ...state, phase, url }, body), url, method, followRedirects:false,
    requestTimeout:8000, headers:{ Accept:'application/json', Authorization:authorization,
      ...(method === 'POST' ? { 'Content-Type':'application/json' } : {}) } });
};
const update = (state, phase, match, changes) => output(2, envelope({ ...state, phase },
  [match, changes, { writeConcern:{ w:'majority', j:true } }]));
const matched = !msg.error && msg.payload?.acknowledged === true
  && msg.payload.matchedCount === 1 && msg.payload.modifiedCount === 1;
const accepted = !msg.error && msg.responseUrl === op?.url && msg.statusCode === 200 && rbObject(msg.payload);
const lock = (state, phase) => ({ _id:state.key, kind:rbVersion, state:phase, claim:state.claim });
function release(state, status, code) {
  return update({ ...state, denial:{ status, code } }, 'released', lock(state,'CHECKING'),
    { $set:{ state:state.previousOrder ? 'ORDER' : 'IDLE' }, $unset:{ until:'' } });
}
function readPages(state, phase, page = 0) {
  const client = '/api/v1/clients/' + state.actor.id;
  const path = phase === 'rights' ? client + '/subscriptions?includeFinished=true'
    : client + '/transactions?sort=createDate%2Cdesc';
  return transport({ ...state, page }, phase, path + '&size=' + rbPageSize + '&page=' + page, 'GET', undefined, true);
}
const providerLine = { id:rbProduct, type:'SUBSCRIPTION', count:1 };
function providerPayload(state) {
  return { clientPhone:state.actor.phone, paymentMethod:'WIDGET', products:[providerLine], ...providerLine,
    ...(state.promoCode ? { promoCode:state.promoCode } : {}) };
}

if (!op) {
  const body = rbRequest(msg.payload);
  const authorization = msg.req?.headers?.authorization;
  if (!body?.lookup && !rbEnabled()) return reject(503, 'RA_BOOST_CHECKOUT_UNAVAILABLE');
  if (msg.req?.method !== 'POST' || (origin && !knownOrigin) || Object.keys(msg.req?.query || {}).length || !body) {
    return reject(400, 'RA_BOOST_REQUEST_INVALID');
  }
  if (typeof authorization !== 'string' || !rbBearer.test(authorization)) return reject(401, 'RA_BOOST_AUTH_REQUIRED');
  const state = { ...body, authorization, origin, claim:nodeCrypto.randomUUID(), until:Date.now() + rbCheckMs };
  return transport(state,'profile',rbUser + '/profile');
}

switch (op.phase) {
  case 'profile': {
    const actor = accepted && rbProfile(msg.payload);
    if (!actor) return reject(401, 'RA_BOOST_AUTH_REQUIRED');
    const key = 'ra-boost:rb05:' + rbHash([rbTenant, actor.id, rbProduct].join('\0'));
    return output(1, envelope({ ...op, actor, key, phase:'find' },
      [{ _id:key }, { limit:1, readConcern:{level:'majority'} }]));
  }
  case 'find': {
    if (msg.error || !Array.isArray(msg.payload) || msg.payload.length > 1) return reject(503,'RA_BOOST_CHECKOUT_UNAVAILABLE');
    if ((!op.lookup && !rbEnabled()) || Date.now() >= op.until) return reject(503,'RA_BOOST_CHECKOUT_UNAVAILABLE');
    const row = msg.payload[0];
    if (op.lookup) {
      // No claim, insert, release or provider mutation on this path. Only CUP can return
      // a payment link or settle a browser attempt after checking the exact invoice.
      if (row?._id !== op.key || row.kind !== rbVersion || row.state !== 'ORDER'
        || typeof row.claim !== 'string' || !rbUuid.test(row.claim)
        || typeof row.orderId !== 'string' || !rbUuid.test(row.orderId)) return unknown();
      return response(200, { action:'lookup', productId:rbProduct, transactionId:row.orderId });
    }
    const fields = { kind:rbVersion, state:'CHECKING', claim:op.claim, until:op.until };
    if (!row) return output(3, envelope({ ...op, phase:'inserted' }, [{ _id:op.key, ...fields }, { writeConcern:{w:'majority',j:true} }]));
    if (row._id !== op.key || row.kind !== rbVersion || !rbUuid.test(row.claim || '')
      || (row.orderId != null && !rbUuid.test(row.orderId))
      || (row.state === 'ORDER' && !row.orderId) || (row.state === 'IDLE' && row.orderId)) {
      return reject(503,'RA_BOOST_CHECKOUT_UNAVAILABLE');
    }
    if (!['ORDER','IDLE'].includes(row.state)
      && !(row.state === 'CHECKING' && Number.isSafeInteger(row.until) && row.until <= Date.now())) {
      return reject(409,'RA_BOOST_PREVIOUS_ATTEMPT_PENDING');
    }
    return update({ ...op, previousOrder:row.orderId }, 'claimed', lock({ ...op, claim:row.claim }, row.state),
      { $set:fields });
  }
  case 'inserted':
  case 'claimed': {
    if (op.phase === 'inserted' ? msg.error || msg.payload?.acknowledged !== true : !matched) {
      return reject(409,'RA_BOOST_PREVIOUS_ATTEMPT_PENDING');
    }
    const state = { ...op, claimed:true };
    if (Date.now() >= op.until) return release(state,503,'RA_BOOST_CHECKOUT_UNAVAILABLE');
    return readPages({ ...state, rows:[] }, 'rights');
  }
  case 'rights':
  case 'history': {
    const page = accepted && rbPage(msg.payload, op.page, op.pagination);
    if (!page || Date.now() >= op.until) return release(op,503,'RA_BOOST_RIGHTS_UNVERIFIED');
    const rows = [...op.rows, ...msg.payload.content];
    if (!page.last) return readPages({ ...op, rows, pagination:page }, op.phase, op.page + 1);
    if (op.phase === 'rights') {
      const verdict = rbRights(rows, op.actor.id, Date.now());
      if (verdict.code) return release(op,409,verdict.code);
      return readPages({ ...op, expired:[...verdict.rights], rows:[], pagination:null }, 'history');
    }
    if (!rbHistory(rows, op.actor.id, op.expired, op.previousOrder, Date.now())) {
      return release(op,409,'RA_BOOST_PREVIOUS_ATTEMPT_PENDING');
    }
    return transport({ ...op, rows:undefined, expired:undefined }, 'product', rbUser + '/products/subscriptions/' + rbProduct);
  }
  case 'product':
    if (!accepted || !rbProductTerms(msg.payload)) return release(op,409,'RA_BOOST_PRICE_UNVERIFIED');
    if (op.promoCode) return transport(op, 'promo', rbUser + '/transactions/preview', 'POST', providerPayload(op));
    break;
  case 'promo':
    if (!accepted || !rbPromoMatches(msg.payload,op.amountMinor)) return release(op,409,'RA_BOOST_PRICE_UNVERIFIED');
    break;
  case 'dispatchClaimed': {
    if (!matched) return unknown();
    if (!rbEnabled() || Date.now() >= op.until) {
      const restored = op.previousOrder ? { state:'ORDER',orderId:op.previousOrder } : { state:'IDLE' };
      return update(op,'unsentRestored',lock(op,'DISPATCHING'),{ $set:restored });
    }
    const target = new nodeUrl.URL(op.returnUrl);
    // Keep attribution local. A return from the bank must not start another email visit.
    if (target.searchParams.get('utm_source') === 'unisender') {
      for (const key of ['utm_source','utm_medium','utm_campaign','utm_content','utm_term']) target.searchParams.delete(key);
    }
    const returnUrl = target.href;
    return transport({ ...op, claimed:false }, 'created', rbUser + '/transactions', 'POST',
      { ...providerPayload(op), baseRedirectUrl:returnUrl, redirectUrl:returnUrl, returnUrl,
        successUrl:returnUrl, successRedirectUrl:returnUrl, failUrl:returnUrl,
        failRedirectUrl:returnUrl, failureRedirectUrl:returnUrl });
  }
  case 'unsentRestored':
    return matched ? reject(503,'RA_BOOST_CHECKOUT_UNAVAILABLE') : unknown();
  case 'created': {
    const row = msg.payload;
    if (msg.error || ![200,201].includes(msg.statusCode) || msg.responseUrl !== op.url || !rbObject(row)) return unknown();
    const orderId = rbSame([row.id,row.transactionId]);
    if (!rbUuid.test(orderId || '')) return unknown();
    const links = [row.paymentUrl,row.cardPaymentInfo?.paymentUrl].filter(x => x != null);
    const state = { ...op, orderId, paid:row.paid === true, resultAmount:row.toPay,
      urlFromInvoice:rbBankUrl(rbSame(links)), hadInvoiceLink:links.length > 0 };
    // Persist the provider ID before any reply, even if the amount or link is unusable.
    // Keep the original order binding across re-purchases. Never use a browser return as proof of payment.
    const tags = new nodeUrl.URL(op.returnUrl).searchParams;
    const campaign = tags.get('utm_campaign');
    const fields = { state:'ORDER',orderId };
    if (tags.get('utm_source') === 'unisender' && tags.get('utm_medium') === 'email'
      && tags.get('utm_content') === 'ra_boost' && campaign && /^ph_20[0-9]{2}(0[1-9]|1[0-2])_[a-z]{2,20}$/.test(campaign)
      && op.amountMinor > 0 && op.amountMinor === row.toPay) {
      fields['mailOrders.' + orderId] = { campaign, amount:op.amountMinor };
    }
    return update(state, 'orderSaved', lock(op,'DISPATCHING'), { $set:fields });
  }
  case 'orderSaved':
    if (!matched || op.resultAmount !== op.amountMinor
      || (op.paid ? op.amountMinor !== 0 || op.hadInvoiceLink : !op.urlFromInvoice || op.amountMinor <= 0)) return unknown();
    return transport(op, 'verify', '/api/v1/transactions/' + op.orderId, 'GET', undefined, true);
  case 'verify':
    if (!accepted || !rbVerifiedOrder(msg.payload,op.actor.id,op.orderId,op.amountMinor,op.paid,op.urlFromInvoice,Date.now())) return unknown();
    return response(200, { transactionId:op.orderId, toPay:op.amountMinor, paid:op.paid, paymentUrl:op.urlFromInvoice });
  case 'released':
    return reject(op.denial.status, op.denial.code);
  default:
    return unknown();
}

if (!rbEnabled() || Date.now() >= op.until) return release(op,503,'RA_BOOST_CHECKOUT_UNAVAILABLE');
return update(op,'dispatchClaimed',{ ...lock(op,'CHECKING'), until:{ $gt:Date.now() } },
  { $set:{ state:'DISPATCHING' }, $unset:{ until:'',orderId:'' } });
