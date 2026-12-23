const rbProduct = 'aa5f492e-17d1-4f02-be28-16dad1660f84';
const rbPrice = 880000;
const rbTenant = 'iSkq6G';
const rbViva = 'https://api.vivacrm.ru';
const rbUser = '/end-user/api/v1/' + rbTenant;
const rbPath = '/lk/subscriptions/ra-boost/purchase';
const rbVersion = 'RA_BOOST_RB05_V1';
const rbPageSize = 100;
const rbMaxPages = 25;
const rbCheckMs = 30000;
const rbUuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const rbBearer = /^Bearer [A-Za-z0-9._~+\/=-]{20,8192}$/;
const rbIsProduct = value => typeof value === 'string' && value.toLowerCase() === rbProduct;
const rbObject = x => Boolean(x) && typeof x === 'object' && !Array.isArray(x);
const rbEnabled = () => env.get('LK1_RA_BOOST_CHECKOUT_ENABLED') === 'true';
const rbHash = x => nodeCrypto.createHash('sha256').update(x).digest('hex');

function rbSame(values) {
  const present = values.filter(x => x != null);
  return present.length && present.every(x => typeof x === 'string' && x.length && x === present[0])
    ? present[0] : null;
}

function rbInstant(value) {
  if (typeof value !== 'string') return NaN;
  const match = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  return match && rbValidDate(match[1]) ? Date.parse(value) : NaN;
}

function rbValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function rbExpiryConfirmed(row, now) {
  // Conflicting precise aliases are ambiguous, even if the date-only field looks old.
  const values = [row.activeTo, row.expiresAt, row.expirationDate].filter(x => x !== undefined && x !== null);
  const localDates = values.filter(rbValidDate);
  const instants = values.filter(x => !rbValidDate(x)).map(rbInstant);
  if (!values.length || instants.some(x => !Number.isFinite(x) || x !== instants[0])
    || localDates.some(x => x !== localDates[0])) return false;
  const moscowDate = ms => new Date(ms + 3 * 3600000).toISOString().slice(0, 10);
  if (instants.length) return instants[0] <= now
    && (!localDates.length || localDates[0] === moscowDate(instants[0]));
  // The admin API can return an inclusive Moscow calendar date. A strictly
  // earlier date proves expiry for EXPIRED records without guessing the hour.
  return localDates[0] < moscowDate(now);
}

function rbProductId(row) {
  return rbSame([row.productId, row.subscriptionProductId, row.product?.id, row.product?.uuid]);
}

function rbProfile(row) {
  const id = rbSame([row.id, row.clientId]);
  const phones = [row.phone, row.phoneNumber, row.mobile].filter(x => x != null);
  const normalize = value => {
    if (typeof value !== 'string') return null;
    const digits = value.replace(/\D/g, '');
    if (digits.length === 10) return '7' + digits;
    return /^[78]\d{10}$/.test(digits) ? '7' + digits.slice(1) : null;
  };
  const phone = rbSame(phones.map(normalize));
  return rbUuid.test(id || '') && phone && phones.every(value => normalize(value) === phone)
    ? { id: id.toLowerCase(), phone } : null;
}

function rbOwner(row, actor) {
  const ownerId = rbSame([row.clientId, row.client?.id, row.client?.uuid, row.client?.clientId]);
  return rbUuid.test(ownerId || '') && ownerId.toLowerCase() === actor;
}

function rbReleased(row) {
  return row.isCancelled || row.isCanceled || row.cancelled || row.canceled || row.cancelledAt || row.canceledAt
    || row.revoked || row.isRevoked || row.revokedAt || row.refunded || row.isRefunded || row.refundedAt || row.refundSum;
}

function rbRights(rows, actor, now) {
  const rights = new Set();
  const ids = new Set();
  for (const row of rows) {
    if (!rbObject(row) || !rbProductId(row)) return { code: 'RA_BOOST_RIGHTS_UNVERIFIED' };
    if (!rbIsProduct(rbProductId(row))) continue;
    const owner = row.clientId ?? row.client?.id;
    const id = rbSame([row.subscriptionId, row.id, row.uuid]);
    const transaction = rbSame([row.transactionId, row.transaction?.id]);
    if ((row.clientId != null || row.client != null) && (!rbUuid.test(owner || '') || !rbOwner(row, actor))
      || !rbUuid.test(id || '') || !rbUuid.test(transaction || '') || ids.has(id) || rights.has(transaction)
      || row.visitsTotal !== 7 || !Number.isInteger(row.visitsLeft) || row.visitsLeft < 0 || row.visitsLeft > 7) {
      return { code: 'RA_BOOST_RIGHTS_UNVERIFIED' };
    }
    const status = rbSame([row.status, row.state]);
    if (status === 'ACTIVE' || status === 'NO_VISITS') return { code: 'RA_BOOST_ALREADY_ACTIVE' };
    if (status !== 'EXPIRED' || row.isFrozen || row.frozenUntil || row.holdUntil
      || rbReleased(row) || !rbExpiryConfirmed(row, now)) return { code: 'RA_BOOST_RIGHTS_UNVERIFIED' };
    ids.add(id);
    rights.add(transaction);
  }
  return { rights };
}

function rbReturnUrl(value) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  try {
    const url = new nodeUrl.URL(value);
    if (!['https://padlhub.ru', 'https://www.padlhub.ru'].includes(url.origin)
      || url.username || url.password || url.hash || !['/sub_hab', '/sub_hab/'].includes(url.pathname)
      || url.searchParams.get('phCheckoutReturn') !== 'ra-boost') return null;
    const seen = new Set();
    for (const [key, val] of url.searchParams) {
      if (seen.has(key) || !['phCheckoutReturn', 'authMode', 'utm_source', 'utm_medium', 'utm_campaign',
        'utm_content', 'utm_term'].includes(key) || val.length > 500 || /[\u0000-\u001f\u007f]/.test(val)
        || (key === 'authMode' && !['viva', 'legacy'].includes(val))) return null;
      seen.add(key);
    }
    return url.href;
  } catch { return null; }
}

function rbBankUrl(value) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  try {
    const url = new nodeUrl.URL(value);
    return url.origin === 'https://pay.vivacrm.ru' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function rbRequest(payload) {
  // Deliberately disjoint from a purchase. Older routers reject this body before dispatch.
  if (rbObject(payload) && payload.action === 'lookup' && Object.keys(payload).length === 1) {
    return { lookup:true };
  }
  if (!rbObject(payload) || Object.keys(payload).some(key => !['amountMinor','returnUrl','promoCode'].includes(key))
    || !Number.isSafeInteger(payload.amountMinor) || payload.amountMinor < 0 || payload.amountMinor > rbPrice
    || (payload.promoCode === undefined ? payload.amountMinor !== rbPrice
      : typeof payload.promoCode !== 'string' || !payload.promoCode.trim() || payload.promoCode.length > 100
          || /[\u0000-\u001f\u007f]/.test(payload.promoCode))) return null;
  const returnUrl = rbReturnUrl(payload.returnUrl);
  return returnUrl ? { amountMinor:payload.amountMinor, returnUrl, promoCode:payload.promoCode?.trim() } : null;
}

function rbProductTerms(row) {
  // 7692 — «Групповая тренировка Люберцы Акция», 7694 — «Игра+Тренр Люберцы акционная».
  const directions = [2617, 2680, 2744, 3070, 3284, 3685, 3686, 3687, 3935, 4588, 4790, 5278, 5280, 5549, 5550, 5551, 6181, 6306, 6326, 6859, 6977, 7291, 7692, 7694];
  const types = [605, 839, 847, 1013, 1613, 2349];
  const scope = (rows, expected) => Array.isArray(rows) && rows.length === expected.length
    && rows.every(item => Number.isInteger(item?.id))
    && new Set(rows.map(item => item.id)).size === rows.length && rows.every(item => expected.includes(item.id));
  return rbSame([row.id, row.productId, row.uuid]) === rbProduct && row.cost === rbPrice
    && (row.discountPrice ?? rbPrice) === rbPrice && row.visits === 7 && row.validityDays === 7
    && row.validityMonths === null && row.activationDays === 1 && row.freezingDays === 0
    && row.hasStudioLimitation === false && row.hasDayLimitation === false && row.hasDayTimeLimitation === false
    && row.hasTimeRangeLimitation === false && row.hasDirectionLimitation === true && row.hasTypeLimitation === true
    && scope(row.availableDirections, directions) && scope(row.availableTypes, types);
}

function rbPage(row, index, state) {
  const count = row.totalElements;
  const pages = row.totalPages;
  if (!Number.isSafeInteger(count) || count < 0 || count > rbPageSize * rbMaxPages
    || !Number.isInteger(pages) || pages > rbMaxPages
    || (pages !== Math.ceil(count / rbPageSize) && !(count === 0 && pages === 1))
    || row.number !== index || row.size !== rbPageSize || row.last !== (index + 1 >= pages)
    || !Array.isArray(row.content) || row.numberOfElements !== row.content.length
    || row.content.length !== Math.max(0, Math.min(rbPageSize, count - index * rbPageSize))
    || (state && (state.count !== count || state.pages !== pages))) return null;
  return { count, pages, last: row.last };
}

function rbTerminalUnpaid(row, now) {
  const card = row.cardPaymentInfo;
  return row.status === 'UNPAID' && card?.status === 'REJECTED' && card.declineOutcome === 'EXPIRED'
    && card.declineReason === 'OTHER' && card.declineMessage === null && rbInstant(row.paymentDueDate) <= now
    && row.processingStatus === null && row.possibleDoublePayment === false && row.receiptPending === false
    && !row.paymentDate && !row.paidAt && row.paid !== true && !row.paidAmountMinor && !row.amountPaidMinor
    && !row.acquiringAuthCode && !row.acquiringRrnCode && !row.refundedAt && !row.refundSum
    && !row.clientSubscriptionId && !row.clientSubscription?.id
    && ['receipts','purchasedServices','executedSurcharges','paidByOtherSaleBookingIds','transactionRefunds']
      .every(key => Array.isArray(row[key]) && row[key].length === 0)
    && row.products.every(line => line.used !== true && line.refunded !== true && !line.clientSubscriptionId);
}

function rbHistory(rows, actor, expired, previousOrder, now) {
  const seen = new Set();
  const matched = new Set();
  for (const row of rows) {
    if (!rbObject(row) || !Array.isArray(row.products) || row.products.length === 0) return false;
    const id = rbSame([row.id, row.uuid, row.transactionId]);
    if (!rbUuid.test(id || '') || seen.has(id)) return false;
    seen.add(id);
    const lineIds = row.products.map(line => rbSame([line?.id, line?.productId, line?.product?.id, line?.uuid]));
    const topIds = [row.productId, row.subscriptionProductId, row.product?.id, row.product?.uuid].filter(value => value != null);
    const topId = rbSame(topIds);
    if (lineIds.some(value => !rbUuid.test(value || '')) || (topIds.length && !rbUuid.test(topId || ''))
      || ((row.clientId != null || row.client != null) && !rbOwner(row, actor))) return false;
    if (!lineIds.some(rbIsProduct)) {
      if (id === previousOrder || expired.includes(id) || rbIsProduct(topId)) return false;
      continue;
    }
    if (!rbOwner(row, actor) || row.products.length !== 1 || row.products[0].type !== 'SUBSCRIPTION'
      || row.products[0].count !== 1 || rbReleased(row)
      || rbReleased(row.products[0]) || (topId && !rbIsProduct(topId))) return false;
    const state = rbSame([row.status, row.state, row.paymentStatus, row.transactionStatus]);
    if (state === 'PAID' && expired.includes(id) && rbSettled(row)) {
      matched.add(id);
    } else if (state !== 'UNPAID' || !rbTerminalUnpaid(row, now)) {
      return false;
    }
  }
  return (!previousOrder || seen.has(previousOrder)) && expired.every(id => matched.has(id));
}

function rbAmount(row, keys) {
  const values = keys.filter(key => row[key] !== undefined).map(key => row[key]);
  return values.length && values.every(x => Number.isSafeInteger(x) && x >= 0 && x === values[0])
    ? values[0] : null;
}

function rbPromoMatches(row, expected) {
  const sum = rbAmount(row, ['sum','sumMinor','sumKopecks']);
  const discount = rbAmount(row, ['discount','discountMinor','discountKopecks']);
  const total = rbAmount(row, ['toPay','toPayMinor','toPayKopecks']);
  return sum === rbPrice && discount > 0 && total === expected && total + discount === sum;
}

function rbSettled(row) {
  return (row.cardPaymentInfo == null || row.cardPaymentInfo.status === 'CONFIRMED')
    && row.processingStatus == null && !row.possibleDoublePayment;
}

function rbWaitingInvoice(row, line, now) {
  // Match CUP checkout-policy's active invoice contract. WAITING is never proof of expiry.
  const legs = row.paymentLegs;
  const card = row.cardPaymentInfo;
  return row.status === 'WAITING' && rbInstant(row.createDate) <= now && row.id != null
    && (row.transactionUuid == null || row.transactionUuid === row.id)
    && (row.transactionFormat == null || row.transactionFormat === 'SUBSCRIPTION')
    && (row.productId == null || row.productId === rbProduct) && line.id === rbProduct
    && Array.isArray(row.products) && Number.isSafeInteger(row.discount)
    && row.possibleDoublePayment === false && row.receiptPending === false && !row.paid
    && !row.acquiringAuthCode && !row.acquiringRrnCode && row.deposit === 0
    && line.cost === row.sum && line.discount === row.discount && !line.used
    && !row.clientSubscriptionId && !row.clientSubscription?.id && !line.clientSubscriptionId
    && !line.clientSubscription?.id && !row.paidAmount && !row.paidAmountMinor && !row.paidAmountKopecks
    && !row.amountPaidMinor && [row,line].every(item => !item.refundedAmount && !item.refundDate
      && !item.cancellationDate && (item.refundStatus == null || item.refundStatus === 'NONE')
      && ![item.status,item.state,item.processingStatus].some(value => /CANCEL|VOID|REVOK|REFUND/i.test(String(value ?? '')))
      && [item.refunds,item.transactionRefunds].every(v => v == null || (Array.isArray(v) && !v.length)))
    && ['receipts','purchasedServices','executedSurcharges','paidByOtherSaleBookingIds','transactionRefunds']
      .every(key => Array.isArray(row[key]) && row[key].length === 0)
    && ['cardPaymentStatus','payments','cardPayments','paymentAttempts','payment','paymentInfo']
      .every(key => row[key] == null)
    && Array.isArray(legs) && legs.length === 1 && legs[0]?.source === 'CARD_ONLINE'
    && legs[0].amountKopecks === row.toPay && Object.keys(legs[0]).length === 2
    && rbObject(card) && Object.keys(card).every(key =>
      ['paymentId','paymentUrl','status','declineOutcome','declineReason','declineMessage'].includes(key))
    && typeof card.paymentId === 'string' && /^[a-zA-Z0-9-]{1,100}$/.test(card.paymentId)
    && typeof card.paymentUrl === 'string' && /^https:\/\/pay\.vivacrm\.ru\/[A-Za-z0-9_/?=&.%~-]{1,4032}$/.test(card.paymentUrl);
}

function rbVerifiedOrder(row, actor, id, amount, paid, url, now) {
  const line = row.products?.[0];
  const card = row.cardPaymentInfo;
  const status = rbSame([row.status,row.state,row.paymentStatus,row.transactionStatus]);
  return rbSame([row.id, row.uuid, row.transactionId]) === id && rbOwner(row, actor)
    && row.products?.length === 1 && rbSame([line?.id,line?.productId,line?.product?.id,line?.uuid]) === rbProduct
    && line.type === 'SUBSCRIPTION' && line.count === 1
    && row.toPay === amount && row.sum === rbPrice && (row.discount ?? 0) === rbPrice - amount
    && !rbReleased(row) && !rbReleased(line)
    && (row.paymentUrl == null || (!paid && row.paymentUrl === url))
    && (row.currency == null || row.currency === 'RUB')
    && (paid ? status === 'PAID' && rbSettled(row) && amount === 0 && !card?.paymentUrl
      : (status === 'UNPAID' || (status === 'WAITING' && rbWaitingInvoice(row,line,now)))
        && !!url && row.paymentMethod === 'WIDGET' && row.processingStatus == null
        && !row.possibleDoublePayment && !row.paymentDate && !row.paidAt && row.paid !== true && amount > 0
        && ['NEW','UNPAID'].includes(card?.status) && card.declineOutcome == null && card.declineReason == null
        && card.declineMessage == null && rbInstant(row.paymentDueDate) > now && rbBankUrl(card.paymentUrl) === url);
}
