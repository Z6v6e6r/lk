// Self-contained: the exact same verifier runs in both booking gateways and in preview.
// The caller supplies only server-authenticated identity and direct Viva GET responses.
export function letoPayment() {
  const product = '906e163f-52c3-442d-9054-6466fe2f4d34';
  const seller = 'c10a9972-c8dd-43c3-beaa-b1672856ad9f';
  const studio = '3266d827-2662-4540-9376-daac10f3875e';
  const amount = 680000;
  const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
  const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
  const same = (value, ...aliases) => aliases.every(x => x == null || x === value);
  const exact = values => {
    const id = values.find(x => x != null);
    return uuid(id) && same(id, ...values) ? id : null;
  };
  // The accounting location is independent of the subscription's network coverage.
  const merchant = r => exact([r.organization?.id,r.organizationId,r.organization?.uuid]) === seller
    && exact([r.paymentStudio?.id,r.paymentStudioId,r.paymentStudio?.uuid]) === studio
    && consistentRoute(r);
  // Viva may omit issuer and fiscal identifiers. Never override conflicting values.
  const consistentRoute = r => same(seller,r.organizationId,r.organization?.id,r.organization?.uuid,
    r.sellerOrganizationId,r.sellerOrganization?.id,r.sellerOrganization?.uuid,
    r.paymentOrganizationId,r.paymentOrganization?.id,r.paymentOrganization?.uuid,r.merchantOrganizationId,
    r.paymentStudio?.organizationId,r.paymentStudio?.organization?.id,r.paymentStudio?.organization?.uuid)
    && same(studio,r.paymentStudioId,r.paymentStudio?.id,r.paymentStudio?.uuid);
  const owners = r => [r.clientId, r.client?.id, r.client?.uuid, r.client?.clientId, r.ownerClientId];
  const instances = r => [r.subscriptionId, r.clientSubscriptionId, r.id, r.uuid];
  const transactions = r => [r.transactionId, r.purchaseTransactionId, r.transactionUuid, r.transaction?.id, r.transaction?.uuid];
  const alive = r => object(r) && !r.refundDate && !r.cancellationDate && !r.frozenAt
    && !r.refundPending && !r.voided && !r.isVoided && same(true,r.paid,r.isPaid)
    && [r.status,r.state,r.processingStatus,r.paymentStatus].every(v => v == null ||
      (typeof v === 'string' && !/REFUND|CANCEL|REVERSE|CHARGEBACK|REVOK|VOID|FAIL|REJECT|FROZEN|HOLD|UNPAID|PARTIAL|PENDING|WAITING|EXPIRED/i.test(v)))
    && !r.refundedAt && !r.refunded && !r.isRefunded && !r.refunder
    && !r.refaunder && !r.cancelledAt && !r.canceledAt && !r.revokedAt && !r.revoked && !r.isRevoked
    && !r.cancelled && !r.canceled && !r.isCancelled && !r.isCanceled && !r.isFrozen && !r.frozenUntil && !r.holdUntil
    && same(0, r.refundSum, r.refundedAmount) && same('NONE', r.refundStatus)
    && [r.transactionRefunds, r.refunds].every(x => x == null || (Array.isArray(x) && !x.length));
  const fiscal = value => typeof value === 'string' ? /^[1-9]\d*$/.test(value) : Number.isSafeInteger(value) && value > 0;
  const fiscalFields = ['fnNumber','fiscalDocumentNumber','fiscalDocumentAttribute'];
  const saleReceipt = (r,actor,transaction,id) => alive(r) && uuid(r.id) && same(r.id,r.uuid,r.receiptId)
    && consistentRoute(r) && same(actor,...owners(r)) && same(transaction,...transactions(r))
    && same(id,r.subscriptionId,r.clientSubscriptionId) && same(product,r.productId,r.product?.id,r.product?.uuid,r.subscriptionProductId)
    && same('RUB',r.currency) && same('SUBSCRIPTION_SELL',r.type) && same('done',r.status) && same(amount,r.total)
    && !r.errorCode && !r.errorText && !r.errorCategory && !r.errorRetryable && !r.receiptPending
    && fiscalFields.every(k=>r[k]==null || fiscal(r[k]));
  const date = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  const time = (value, zoned) => {
    if (typeof value !== 'string' || !date(value.slice(0,10))
      || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)?$/.test(value)) return NaN;
    if (/(?:Z|[+-]\d\d:\d\d)$/.test(value)) return Date.parse(value);
    return zoned ? NaN : Date.parse(value + '+03:00');
  };
  const account = (ctx, id) => ctx?.tenantKey === 'iSkq6G' && uuid(ctx.actorClientId) && uuid(id);
  const ownerPath = ctx => '/api/v1/clients/' + ctx.actorClientId + '/subscriptions?includeFinished=true&size=200&page=0';
  const paymentPath = id => '/api/v1/transactions/' + id;
  const response = (msg, path) => !msg.error && msg.statusCode === 200 && msg.method === 'GET'
    && msg.url === 'https://api.vivacrm.ru' + path && msg.responseUrl === msg.url
    && !msg.redirectList?.length && object(msg.payload);
  const one = rows => Array.isArray(rows) && rows.length === 1 && object(rows[0]) ? rows[0] : null;
  const sku = r => [r.product?.id,r.product?.uuid,r.productId,r.subscriptionProductId,r.templateId,r.template?.id];
  const expired = (r,now) => {
    if (r.status!=='EXPIRED' || !same('EXPIRED',r.state,r.subscriptionStatus) || !date(r.expirationDate)
      || r.isFrozen || r.frozenUntil || r.frozenAt || r.holdUntil || r.refundPending) return false;
    const end = Date.parse(r.expirationDate+'T23:59:59.999+03:00');
    const start=date(r.activationDate) ? Date.parse(r.activationDate+'T00:00:00+03:00') : time(r.activationDate,false);
    return start<=end && end<now && [r.expiresAt,r.activeTo].every(v=>v==null || v===r.expirationDate
      || (time(v,false)<=now && time(v,false)>end-86400000 && time(v,false)<=end));
  };
  const fullReturn = (r,now) => r.status==='REFUNDED' && same('REFUNDED',r.state,r.subscriptionStatus)
    && r.refundSum===amount && same(amount,r.refundedAmount) && time(r.refundedAt,false)<=now
    && !r.refundPending && !r.receiptPending && same(true,r.refunded,r.isRefunded)
    && (r.refundStatus==null || ['REFUND','REFUNDED','FULL','COMPLETED'].includes(r.refundStatus));
  // Validate across all orders for this buyer, not only the requested transaction.
  const soleRight = (page,id,now) => page.content.every(r=>!sku(r).some(v=>typeof v==='string' && v.toLowerCase()===product)
    || (exact(sku(r))===product && (exact(instances(r))===id || expired(r,now) || fullReturn(r,now))));
  const instance = (ctx, id, page, now) => {
    if (!account(ctx,id) || !Number.isSafeInteger(now) || !object(page) || !Array.isArray(page.content)
      || page.content.length > 200 || page.totalElements !== page.content.length || !same(page.content.length,page.numberOfElements) || page.number !== 0
      || page.last !== true || page.totalPages !== 1 || !same(0, page.pageable?.pageNumber)
      || page.hasNext || !page.content.every(object)) return null;
    const s = one(page.content.filter(row => instances(row).includes(id)));
    if (!alive(s) || s.receiptPending || !soleRight(page,id,now) || exact(instances(s)) !== id || !same(ctx.actorClientId,...owners(s))
      || exact(sku(s)) !== product
      || s.status !== 'ACTIVE' || !same('ACTIVE',s.state,s.subscriptionStatus)
      || s.paymentMethod !== 'WIDGET' || s.cost !== amount || !same('RUB',s.currency)
      || s.variant !== 'BY_VISITS' || s.appliesTo !== 'BOOKING' || s.visitsTotal !== 30
      || !Number.isInteger(s.visitsLeft) || s.visitsLeft < 1 || s.visitsLeft > 30
      || s.hasStudioLimitation !== false || !date(s.expirationDate)) return null;
    const from = date(s.activationDate) ? Date.parse(s.activationDate+'T00:00:00+03:00') : time(s.activationDate,false);
    const until = Date.parse(s.expirationDate+'T23:59:59.999+03:00');
    const transaction = exact(transactions(s));
    const receipt = one(s.receipts);
    if (!(from <= now && now <= until) || !transaction
      || !consistentRoute(s) || !saleReceipt(receipt,ctx.actorClientId,transaction,id)
      || page.content.filter(row => transactions(row).includes(transaction)).length !== 1) return null;
    return { tenant:ctx.tenantKey, actor:ctx.actorClientId, id, product, transaction, receipt:receipt.id,
      fiscalValues:fiscalFields.map(k=>receipt[k] == null ? null : String(receipt[k])), from, until, started:now };
  };
  const fresh = (p, ctx, id, now) => account(ctx,id) && p?.product === product && p.tenant === ctx.tenantKey
    && p.actor === ctx.actorClientId && p.id === id && uuid(p.transaction) && uuid(p.receipt)
    && Number.isSafeInteger(now) && Number.isSafeInteger(p.started) && p.started <= now && now-p.started < 20000
    && p.from <= now && now <= p.until;
  const confirm = (ctx, id, p, t, now) => {
    if (!fresh(p,ctx,id,now) || !alive(t) || exact([t.id,t.transactionId,t.uuid,t.transactionUuid]) !== p.transaction
      || exact(owners(t)) !== ctx.actorClientId || !same(id,t.clientSubscriptionId,t.subscriptionId)
      || !merchant(t) || t.paymentMethod !== 'WIDGET'
      || t.status !== 'PAID' || !same('PAID',t.paymentStatus,t.transactionStatus,t.state)
      || t.transactionFormat !== 'SUBSCRIPTION' || t.sum !== amount || t.toPay !== amount || t.discount !== 0
      || t.deposit !== 0 || !same('RUB',t.currency,t.organization?.currency) || t.possibleDoublePayment !== false || t.processingStatus != null
      || !Array.isArray(t.transactionRefunds) || t.transactionRefunds.length || t.receiptPending !== false
      || (t.createDate!=null && !(time(t.createDate,true)<=time(t.paymentDate,true)))
      || !alive(t.cardPaymentInfo) || t.cardPaymentInfo.declineOutcome!=null || t.cardPaymentInfo.status !== 'CONFIRMED' || !(time(t.paymentDate,true) <= now)) return null;
    const line = one(t.products), leg = one(t.paymentLegs), receipt = one(t.receipts);
    if (!alive(line) || !alive(leg) || !saleReceipt(receipt,ctx.actorClientId,p.transaction,id) || line.type !== 'SUBSCRIPTION' || !same(1,t.productsCount)
      || exact([line.id,line.uuid,line.productId,line.product?.id,line.product?.uuid,t.productId,t.subscriptionProductId]) !== product
      || !same(id,line.clientSubscriptionId,line.subscriptionId,leg.clientSubscriptionId,leg.subscriptionId,
        t.cardPaymentInfo.clientSubscriptionId,t.cardPaymentInfo.subscriptionId) || line.count !== 1 || line.cost !== amount
      || line.discount !== 0 || !same('RUB',line.currency,leg?.currency,receipt?.currency)
      || leg?.source !== 'CARD_ONLINE' || leg.amountKopecks !== amount
      || receipt.id !== p.receipt || receipt.type !== 'SUBSCRIPTION_SELL' || receipt.status !== 'done'
      || ![line,leg,t.cardPaymentInfo].every(consistentRoute)
      || !same(p.transaction,...transactions(leg),...transactions(line),...transactions(t.cardPaymentInfo))
      || !same(ctx.actorClientId,...owners(leg),...owners(line),...owners(t.cardPaymentInfo))
      || receipt.total !== amount || !Array.isArray(p.fiscalValues) || p.fiscalValues.length!==fiscalFields.length
      || fiscalFields.some((k,i)=>receipt[k]!=null && p.fiscalValues[i]!=null && String(receipt[k])!==p.fiscalValues[i])) return null;
    const proof = { ...p, verified:now };
    delete proof.fiscalValues;
    return proof;
  };
  const valid = (p,ctx,id,now) => fresh(p,ctx,id,now) && Number.isSafeInteger(p.verified)
    && p.started <= p.verified && p.verified <= now;
  return { saleReceipt, fiscalFields, alive, sku, instances, transactions, expired, fullReturn, product, seller, studio, amount, merchant, consistentRoute, time, uuid, exact, same, owners, account, ownerPath, paymentPath, response, instance, confirm, valid };
}
