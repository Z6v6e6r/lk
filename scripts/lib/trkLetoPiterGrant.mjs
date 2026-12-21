// Embedded only in the preview and booking routers, never in checkout.
// The private release input is a single digest, not a list or a client claim.
export function piterGrant(api, crypto, pin, covers) {
  const { alive, same, exact, instances, transactions, sku, owners, product, amount, time } = api;
  const empty = rows => Array.isArray(rows) && rows.length === 0;
  // The issuer must agree across all aliases. The issuing studio may
  // differ from the checkout studio used by the paid offer.
  const issuer = r => same(api.seller,r.organizationId,r.organization?.id,r.organization?.uuid,
    r.sellerOrganizationId,r.sellerOrganization?.id,r.sellerOrganization?.uuid,
    r.paymentOrganizationId,r.paymentOrganization?.id,r.paymentOrganization?.uuid,r.merchantOrganizationId,
    r.paymentStudio?.organizationId,r.paymentStudio?.organization?.id,r.paymentStudio?.organization?.uuid)
    && same('RUB',r.currency,r.organization?.currency);
  const matches = p => crypto?.createHash('sha256').update(JSON.stringify([
    'leto-piter-v1', p.tenant, p.actor, p.id, product, p.transaction, p.from, p.until,
  ])).digest('hex') === pin;
  const current = (p, ctx, id, now) => api.account(ctx,id) && p?.piterGrant === true
    && p.tenant === ctx.tenantKey && p.actor === ctx.actorClientId && p.id === id && p.product === product
    && api.uuid(p.transaction) && Number.isSafeInteger(now) && Number.isSafeInteger(p.started)
    && p.started <= now && now - p.started < 20000 && p.from <= p.started && now <= p.until && matches(p);
  const instance = (ctx, id, page, now) => {
    const paid = api.instance(ctx,id,page,now);
    if (paid) return paid;
    if (!api.account(ctx,id) || !Array.isArray(page?.content) || page.content.length > 200
      || page.totalElements !== page.content.length || !same(page.content.length,page.numberOfElements)
      || page.number !== 0 || !same(0,page.pageable?.pageNumber) || page.last !== true || page.totalPages !== 1
      || page.hasNext || !page.content.every(r => r && typeof r === 'object' && !Array.isArray(r))) return null;
    const rows = page.content.filter(r => instances(r).includes(id));
    const s = rows[0];
    if (rows.length !== 1 || !alive(s) || s.status !== 'ACTIVE' || !same('ACTIVE',s.state,s.subscriptionStatus)
      || exact(instances(s)) !== id || !same(ctx.actorClientId,...owners(s)) || exact(sku(s)) !== product
      || s.paymentMethod !== 'NO_PAYMENT' || s.cost !== 0 || !issuer(s) || !empty(s.receipts)
      || s.receiptPending || s.variant !== 'BY_VISITS' || s.appliesTo !== 'BOOKING' || s.visitsTotal !== 30
      || !covers(s) || !/^\d{4}-\d\d-\d\d$/.test(s.expirationDate)) return null;
    const transaction = exact(transactions(s));
    if (!transaction || page.content.some(r => r !== s && (transactions(r).includes(transaction)
      || (sku(r).some(v => typeof v === 'string' && v.toLowerCase() === product)
        && !(exact(sku(r)) === product && (api.expired(r,now) || api.fullReturn(r,now))))))) return null;
    const link = { piterGrant:true, tenant:ctx.tenantKey, actor:ctx.actorClientId, id, product, transaction,
      from:time(s.activationDate,false), until:time(s.expirationDate+'T23:59:59.999+03:00',true), started:now };
    return current(link,ctx,id,now) ? link : null;
  };
  const confirm = (ctx, id, p, t, now) => {
    if (!p?.piterGrant) return api.confirm(ctx,id,p,t,now);
    if (!current(p,ctx,id,now) || !alive(t) || exact([t.id,t.transactionId,t.uuid,t.transactionUuid]) !== p.transaction
      || exact(owners(t)) !== ctx.actorClientId || !same(id,t.clientSubscriptionId,t.subscriptionId)
      || exact([t.organization?.id,t.organizationId,t.organization?.uuid]) !== api.seller
      || t.paymentMethod !== 'NO_PAYMENT' || t.status !== 'PAID' || !same('PAID',t.paymentStatus,t.transactionStatus,t.state)
      || t.transactionFormat !== 'SUBSCRIPTION' || t.sum !== amount || t.discount !== amount || t.toPay !== 0
      || t.deposit !== 0 || !issuer(t) || t.possibleDoublePayment !== false
      || t.processingStatus != null || t.receiptPending !== false || t.cardPaymentInfo != null
      || !empty(t.transactionRefunds) || !empty(t.paymentLegs) || !empty(t.receipts) || !(time(t.paymentDate,true) <= now)
      || !Array.isArray(t.products) || t.products.length !== 1 || !same(1,t.productsCount)) return null;
    const line = t.products[0];
    if (!alive(line) || !issuer(line) || line.type !== 'SUBSCRIPTION' || line.count !== 1 || line.cost !== amount || line.discount !== amount
      || exact([line.id,line.uuid,line.productId,line.product?.id,line.product?.uuid,t.productId,t.subscriptionProductId]) !== product
      || !same(id,line.clientSubscriptionId,line.subscriptionId) || !same(ctx.actorClientId,...owners(line))
      || !same(p.transaction,...transactions(line))) return null;
    return { ...p, verified:now };
  };
  const valid = (p,ctx,id,now) => p?.piterGrant ? current(p,ctx,id,now) && Number.isSafeInteger(p.verified)
    && p.started <= p.verified && p.verified <= now : api.valid(p,ctx,id,now);
  return { ...api, instance, confirm, valid };
}

export function grantTarget(target) {
  return target?.resolutionSource === 'SERVER' && target.category === 'TOURNAMENT'
    && target.externalEventTypeId === 'viva:direction:5550:type:1013';
}
