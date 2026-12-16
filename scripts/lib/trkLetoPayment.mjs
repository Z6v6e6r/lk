// Self-contained: the exact same verifier runs in both booking gateways and in preview.
// The caller supplies only server-authenticated identity and direct Viva GET responses.
export function letoPayment() {
  const product = '906e163f-52c3-442d-9054-6466fe2f4d34';
  const seller = 'a905ae22-981e-4fdc-8d70-1232c9647d63';
  const studio = '1ea77cbf-bc36-49a1-96d6-f35c216a409b';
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
    && same(seller,r.paymentStudio?.organization?.id,r.paymentStudio?.organizationId,r.paymentOrganizationId,
      r.paymentOrganization?.id,r.merchantOrganizationId,r.sellerOrganizationId);
  const fiscalSeller = r => exact([r.organizationId,r.organization?.id,r.organization?.uuid,
    r.sellerOrganizationId,r.sellerOrganization?.id]) === seller
    && same(seller,r.paymentOrganizationId,r.paymentOrganization?.id,r.merchantOrganizationId,
      r.paymentStudio?.organizationId,r.paymentStudio?.organization?.id)
    && same(studio,r.paymentStudioId,r.paymentStudio?.id);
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
  const instance = (ctx, id, page, now) => {
    if (!account(ctx,id) || !Number.isSafeInteger(now) || !object(page) || !Array.isArray(page.content)
      || page.content.length > 200 || page.totalElements !== page.content.length || !same(page.content.length,page.numberOfElements) || page.number !== 0
      || page.last !== true || page.totalPages !== 1 || !same(0, page.pageable?.pageNumber)
      || page.hasNext || !page.content.every(object)) return null;
    const s = one(page.content.filter(row => instances(row).includes(id)));
    if (!alive(s) || exact(instances(s)) !== id || !same(ctx.actorClientId,...owners(s))
      || exact([s.product?.id,s.product?.uuid,s.productId,s.subscriptionProductId,s.templateId,s.template?.id]) !== product
      || s.status !== 'ACTIVE' || !same('ACTIVE',s.state,s.subscriptionStatus)
      || s.paymentMethod !== 'WIDGET' || s.cost !== amount || !same('RUB',s.currency)
      || s.variant !== 'BY_VISITS' || s.appliesTo !== 'BOOKING' || s.visitsTotal !== 30
      || !Number.isInteger(s.visitsLeft) || s.visitsLeft < 1 || s.visitsLeft > 30
      || s.hasStudioLimitation !== false || !date(s.expirationDate)) return null;
    const from = date(s.activationDate) ? Date.parse(s.activationDate+'T00:00:00+03:00') : time(s.activationDate,false);
    const until = Date.parse(s.expirationDate+'T23:59:59.999+03:00');
    const transaction = exact(transactions(s));
    const receipt = one(s.receipts);
    if (!(from <= now && now <= until) || !transaction || !alive(receipt) || !uuid(receipt?.id)
      || !same(seller,receipt.organizationId,receipt.organization?.id,receipt.sellerOrganizationId,receipt.merchantOrganizationId,
        receipt.paymentOrganizationId,s.organizationId,s.organization?.id) || !same(studio,s.paymentStudioId,s.paymentStudio?.id)
      || !same(transaction,receipt.transactionId,receipt.transaction?.id) || !same('RUB',receipt.currency)
      || !same('SUBSCRIPTION_SELL',receipt.type) || !same('done',receipt.status) || !same(amount,receipt.total)
      || page.content.filter(row => transactions(row).includes(transaction)).length !== 1) return null;
    return { tenant:ctx.tenantKey, actor:ctx.actorClientId, id, product, transaction, receipt:receipt.id, from, until, started:now };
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
      || !alive(t.cardPaymentInfo) || t.cardPaymentInfo.status !== 'CONFIRMED' || !(time(t.paymentDate,true) <= now)) return null;
    const line = one(t.products), leg = one(t.paymentLegs), receipt = one(t.receipts);
    if (!alive(line) || !alive(leg) || !alive(receipt) || line.type !== 'SUBSCRIPTION' || !same(1,t.productsCount)
      || exact([line.id,line.uuid,line.productId,line.product?.id,line.product?.uuid,t.productId]) !== product
      || !same(id,line.clientSubscriptionId,line.subscriptionId) || line.count !== 1 || line.cost !== amount
      || line.discount !== 0 || !same('RUB',line.currency,leg?.currency,receipt?.currency)
      || leg?.source !== 'CARD_ONLINE' || leg.amountKopecks !== amount
      || !fiscalSeller(receipt) || receipt?.id !== p.receipt || receipt.type !== 'SUBSCRIPTION_SELL' || receipt.status !== 'done'
      || !same(seller,receipt.organizationId,receipt.organization?.id,leg.organizationId,leg.organization?.id,
        line.organizationId,line.organization?.id,t.cardPaymentInfo.organizationId)
      || !same(p.transaction,receipt.transactionId,receipt.transaction?.id,leg.transactionId,leg.transaction?.id,line.transactionId)
      || !same(ctx.actorClientId,...owners(receipt),...owners(leg),...owners(line))
      || receipt.total !== amount || ![receipt.fnNumber,receipt.fiscalDocumentNumber,receipt.fiscalDocumentAttribute].every(fiscal)) return null;
    return { ...p, verified:now };
  };
  const valid = (p,ctx,id,now) => fresh(p,ctx,id,now) && Number.isSafeInteger(p.verified)
    && p.started <= p.verified && p.verified <= now;
  return { product, seller, studio, amount, merchant, time, uuid, exact, same, owners, account, ownerPath, paymentPath, response, instance, confirm, valid };
}
