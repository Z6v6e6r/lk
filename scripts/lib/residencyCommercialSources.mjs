import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { extractSubscriptionPricePreviewSource } from './subscriptionPricePreviewSources.mjs';
import { optimizeResidencyPreviewUsageReads, residencyContextSource, residencyReplace } from './residencyBookingSources.mjs';

export function addCommercialResidencyGateway(source) {
  source = residencyReplace(source, '  const base = (readGlobal("subscriptions_runtime_api_base_url") || "").replace(/\\/+$/, "");',
    `  if (value.method === "POST" && context?.caller === "split_create_readonly_preflight"
    && context.step === "residency_context" && context.managedAction === "CREATE_GAME"
    && context.residencyReturnPhase === "exercise" && context.exerciseId === "preflight:" + context.operationId
    && residencyIdentity(context)) {
    const config = residencyConfig(context);
    return !!config && value.url === config.url && context.residencyRequestUrl === config.url
      && value.headers?.Authorization === context.authHeader
      && value.headers?.["X-Subscriptions-Integration-Token"] === config.token
      && isObj(value.payload) && Object.keys(value.payload).length === 1
      && value.payload.clientSubscriptionId === context.clientSubscriptionId;
  }
  const base = (readGlobal("subscriptions_runtime_api_base_url") || "").replace(/\\/+$/, "");`);
  source = residencyReplace(source, '    method, url, payload, _subscriptionBooking: { ...ctx, step },',
    '    method, url, payload, headers, _subscriptionBooking: { ...ctx, step },');
  source = residencyReplace(source, '  if (malformedRestrictions || preflightAvailability.filterSplitEligibleSubscriptions(',
    '  if (malformedRestrictions || (!residencyIdentity(ctx) && preflightAvailability.filterSplitEligibleSubscriptions(');
  source = residencyReplace(source, '  ).length !== 1) {\n    return finishError(ctx, 409, "Абонемент не подходит для выбранной даты и формата игры",',
    '  ).length !== 1)) {\n    return finishError(ctx, 409, "Абонемент не подходит для выбранной даты и формата игры",');
  source = residencyReplace(source, `  if ((!firstUse && row.status !== 'ACTIVE') || !identitySelected`,
    `  const paidResidencyNew = residencyIdentity(ctx) && row.status === 'NEW';
  if ((!firstUse && !paidResidencyNew && row.status !== 'ACTIVE') || !identitySelected`);
  source = residencyReplace(source, `    const firstUse = preflightAvailability.resolveSplitSubscriptionLifecycle(subscription, eventDate(exercise)) === "NEW_FIRST_USE_CANDIDATE";
    const activation = lk1LifecycleInstant(subscription?.activationDate);
    const expiry = lk1LifecycleInstant(subscription?.expirationDate, true);`,
    `    let financialWindow = null;
    if (residencyIdentity(ctx)) {
      try {
        const action = managedActionForTarget({...ctx, category:resolveCategory(exercise)});
        financialWindow = validateResidencyQuoteContext(ctx.residencyContext, ctx.clientSubscriptionId,
          Date.now(), residencyTarget(ctx, exercise), action).binding;
      } catch { return lk1Stop(ctx, "RESIDENCY_BOOKING_CONTEXT_INVALID"); }
    }
    const firstUse = !financialWindow
      && preflightAvailability.resolveSplitSubscriptionLifecycle(subscription, eventDate(exercise)) === "NEW_FIRST_USE_CANDIDATE";
    const activation = financialWindow ? Date.parse(financialWindow.activeFrom) : lk1LifecycleInstant(subscription?.activationDate);
    const expiry = financialWindow ? Date.parse(financialWindow.activeTo) : lk1LifecycleInstant(subscription?.expirationDate, true);`);
  source = residencyReplace(source, '      if (subscription.status !== "ACTIVE") {',
    '      if (subscription.status !== "ACTIVE" && !(financialWindow && subscription.status === "NEW")) {');
  source = residencyReplace(source, `    target.subscriptionValidity = {
      status: subscription.status,
      activationDate: subscription.activationDate, expirationDate: subscription.expirationDate
    };`, `    // Existing in-flight quotes retain the shape they persisted before the financial window was used.
    target.subscriptionValidity = residencyProof
      ? ctx.lk1?.target?.subscriptionValidity ?? { status: "ACTIVE",
        activationDate: residencyProof.binding.activeFrom, expirationDate: residencyProof.binding.activeTo }
      : { status: subscription.status, activationDate: subscription.activationDate, expirationDate: subscription.expirationDate };`);
  const beforeWrite = `  if (ctx.lk1?.rule?.productId===RESIDENCY_PRODUCT_ID) {
    try {
      const proof=validateResidencyQuoteContext(ctx.residencyContext,ctx.clientSubscriptionId,Date.now(),ctx.lk1.target,ctx.managedAction);
      if (ctx.lk1.decision?.subscriptionVisitCount!==0 || !residencyConfig(ctx)) throw Error();
      const current=JSON.parse(lk1Fingerprint(ctx,ctx.lk1));
      if (JSON.stringify(current.residencyBinding)!==JSON.stringify(proof.binding) || lk1Fingerprint(ctx,ctx.lk1)!==ctx.lk1.fingerprint) throw Error();
    } catch {return lk1Stop(ctx,'RESIDENCY_CHANGED_BEFORE_WRITE');}
  }`;
  const guard = `function residencyWriteAllowed(ctx) {
  if (ctx.lk1?.rule?.productId !== RESIDENCY_PRODUCT_ID) return true;
  try {
    const proof = validateResidencyQuoteContext(ctx.residencyContext, ctx.clientSubscriptionId,
      Date.now(), ctx.lk1.target, ctx.managedAction);
    return ctx.lk1.decision?.subscriptionVisitCount === 0 && !!residencyConfig(ctx)
      && JSON.stringify(residencyStoredBinding(ctx.lk1, ctx.clientSubscriptionId)) === JSON.stringify(proof.binding)
      && lk1Fingerprint(ctx, ctx.lk1) === ctx.lk1.fingerprint;
  } catch { return false; }
}
`;
  source = residencyReplace(source, 'const preparePreaccept = (ctx) => {', guard + 'const preparePreaccept = (ctx) => {');
  const reject = '  if (!residencyWriteAllowed(ctx)) return lk1Stop(ctx, "RESIDENCY_CHANGED_BEFORE_WRITE");';
  source = residencyReplace(source, beforeWrite, reject);
  source = residencyReplace(source, '  if (ctx.lk1 && ctx.lk1BeforeCreate === true) {\n    ctx.lk1.createAttemptedAt',
    '  if (ctx.lk1 && ctx.lk1BeforeCreate === true) {\n  ' + reject + '\n    ctx.lk1.createAttemptedAt');
  return residencyReplace(source, '  ctx.lk1CreateAck = {', reject + '\n  ctx.lk1CreateAck = {');
}

export function addCommercialResidencyPreview(source) {
  const hint = stripTypeScriptTypes(fs.readFileSync(new URL('../../src/residency/residencyCandidate.ts', import.meta.url), 'utf8'))
    .replace(/^export /gm, '');
  source = residencyReplace(source, 'const residencyPreviewTarget =',
    hint + '\nconst residencyPreviewTarget =');
  source = residencyReplace(source,
    "    ctx.requestedIds = list.filter(row => row.status === 'ACTIVE').map(row => row.subscriptionId || row.clientSubscriptionId || row.id);",
    `    const instanceId = row => row.subscriptionId || row.clientSubscriptionId || row.id;
    const active = list.filter(row => row.status === 'ACTIVE').map(instanceId);
    const counts = new Map();
    for (const row of list) counts.set(instanceId(row), (counts.get(instanceId(row)) || 0) + 1);
    ctx.optionalResidencyIds = list.filter(row => {
      const id = instanceId(row);
      return row.status === 'NEW' && isResidencyCandidate(row) && typeof id === 'string'
        && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
        && counts.get(id) === 1
        && [row.subscriptionId,row.clientSubscriptionId,row.id].every(alias => alias === undefined || alias === id)
        && [row.clientId,row.client?.id].every(owner => owner === undefined || owner === ctx.actorClientId);
    }).map(instanceId).slice(0, Math.min(3, Math.max(0, 20 - active.length)));
    ctx.requestedIds = [...active, ...ctx.optionalResidencyIds];`);
  source = residencyReplace(source,
    `    if (new Set(providerProductIds).size > 1) return stop('SUBSCRIPTION_PRODUCT_CURRENT_STATE_UNAVAILABLE');`,
    `    if (new Set(providerProductIds).size > 1) {
      if (!ctx.optionalResidencyIds?.includes(id)) return stop('SUBSCRIPTION_PRODUCT_CURRENT_STATE_UNAVAILABLE');
      ctx.instanceErrors[id] = 'SUBSCRIPTION_PRODUCT_CURRENT_STATE_UNAVAILABLE';
      continue;
    }`);
  source = residencyReplace(source, `    if (matches.length === 0) {
      ctx.instanceErrors[id] = 'SUBSCRIPTION_PRODUCT_CURRENT_STATE_UNAVAILABLE';`,
    `    if (matches.length === 0) {
      // The hint may request a cold lookup. Only authenticated CUP evidence can produce the discount.
      if (isResidencyCandidate(ctx.subscriptions[id])) {
        ctx.metadata[id] = { productId: RESIDENCY_PRODUCT_ID };
        continue;
      }
      ctx.instanceErrors[id] = 'SUBSCRIPTION_PRODUCT_CURRENT_STATE_UNAVAILABLE';`);
  source = residencyReplace(source,
    `    if (matches.length !== 1 || row.kind !== 'instance'`,
    `    if (ctx.optionalResidencyIds?.includes(id) && (matches.length !== 1 || row.kind !== 'instance'
      || row.tenantKey !== ctx.tenantKey || row.actorClientId !== ctx.actorClientId || row.subscriptionId !== id
      || row.invalid === true || typeof row.productId !== 'string' || row.productId.toLowerCase() !== RESIDENCY_PRODUCT_ID
      || providerProductIds.some(product => product !== RESIDENCY_PRODUCT_ID))) {
      ctx.instanceErrors[id] = 'SUBSCRIPTION_PRODUCT_CURRENT_STATE_UNAVAILABLE';
      continue;
    }
    if (matches.length !== 1 || row.kind !== 'instance'`);
  source = residencyReplace(source, `    ctx.metadata[id] = row;
    const configured = previewRule`, `    if (eventRoute && ctx.subscriptions[id].status === 'NEW' && row.productId.toLowerCase() !== RESIDENCY_PRODUCT_ID) {
      ctx.instanceErrors[id] = 'SUBSCRIPTION_PRODUCT_CURRENT_STATE_UNAVAILABLE';
      continue;
    }
    ctx.metadata[id] = row;
    const configured = previewRule`);
  source = residencyReplace(source, '  for (const mapping of Object.values(ctx.metadata)) {',
    `  for (const mapping of Object.values(ctx.metadata)) {
    if (mapping.productId === RESIDENCY_PRODUCT_ID) {
      ctx.catalog[mapping.productId] = 'Резидентство ПадлхАБ';
      continue;
    }`);
  if (!source.includes('const readPreviewBasePrice =')) source = optimizeResidencyPreviewUsageReads(source);
  return addResidencyGameTariff(source);
}

function addResidencyGameTariff(source) {
  const splitSource = fs.readFileSync(new URL('../nodered_games_nodes/fn_split_router.js', import.meta.url), 'utf8');
  const resolver = extractSubscriptionPricePreviewSource({ source: splitSource, label: 'split pricing policy',
    roots: ['resolveSplitPricingPolicyResponse'] }).source;
  const joinSource = fs.readFileSync(new URL('../nodered_games_nodes/fn_split_join_prepare.js', import.meta.url), 'utf8');
  const joinMode = extractSubscriptionPricePreviewSource({ source: joinSource, label: 'subscription join pricing',
    roots: ['resolvePaymentMode'] }).source;
  source = residencyReplace(source, '  ctx.exerciseId = exerciseIds[0];', `  ctx.exerciseId = exerciseIds[0];
  // The JOIN owner resolves current campaign pricing only for subscription organizers.
  const splitPayments = Array.isArray(splitPayment.payments)
    ? splitPayment.payments.filter(item => item && typeof item === "object") : [];
  const organizer = splitPayments.find(item => String(item.role || "").trim().toUpperCase() === "ORGANIZER")
    || splitPayments.find(item => Number(item.spot) === 1);
  ctx.residencyJoinUsesCampaign = ((mode) => {
${joinMode}
    return !!toStr(mode) && resolvePaymentMode(mode) === "subscription";
  })(splitPayment.selectedPaymentMode || splitPayment.organizerPaymentMode
    || organizer?.selectedPaymentMode || organizer?.paymentMode);`);
  source = residencyReplace(source, "if (msg.error) return stop('PRICE_PREVIEW_READ_FAILED');", `
const readResidencyPricePolicy = (() => {
${resolver}
  return resolveSplitPricingPolicyResponse;
})();
if (ctx.step === 'residency_pricing_policy') {
  const result = ok() && msg.method === 'GET' && msg.url === ctx.residencyPricingPolicyUrl
    && msg.responseUrl === ctx.residencyPricingPolicyUrl ? readResidencyPricePolicy(msg.payload) : {valid:false};
  const hourly = ctx.target.shareCount === 2 ? result.policy?.twoTeamsHourlyAmount : result.policy?.fourPlayersHourlyAmount;
  const amount = result.policy ? Math.round(hourly * ctx.target.durationMinutes / 60 * 100) : ctx.basePriceMinor;
  if (!result.valid || !Number.isSafeInteger(amount) || amount <= 0 || amount > 1000000) {
    // A missing campaign read suppresses only the new Residency option.
    for (const id of ctx.requestedIds) if (ctx.metadata[id]?.productId.toLowerCase() === RESIDENCY_PRODUCT_ID) {
      ctx.instanceErrors[id] = 'RESIDENCY_PRICING_POLICY_UNAVAILABLE';
    }
  } else {
    ctx.basePriceMinor = amount;
  }
  delete ctx.residencyPricingPolicyUrl;
  delete msg.error; delete msg.responseUrl; delete msg.statusCode; delete msg.headers;
  ctx.pending = [...ctx.requestedIds]; ctx.quotes = []; ctx.step = 'next';
}
if (msg.error) return stop('PRICE_PREVIEW_READ_FAILED');`);
  // Keep the existing ordinary tariff branch and use the same public CUP policy as split checkout.
  return residencyReplace(source, "  if (!Number.isSafeInteger(ctx.basePriceMinor) || ctx.basePriceMinor > 1000000) return stop('SPLIT_EXACT_PRICE_INVALID');",
      `  if (!Number.isSafeInteger(ctx.basePriceMinor) || ctx.basePriceMinor > 1000000) return stop('SPLIT_EXACT_PRICE_INVALID');
  if ((!ctx.existingGame || ctx.residencyJoinUsesCampaign === true)
    && ctx.requestedIds.some(id => ctx.metadata[id]?.productId.toLowerCase() === RESIDENCY_PRODUCT_ID)
    && residencyTransportConfig(key=>residencySetting(key,k=>global.get(k),k=>env.get(k)),'preview')) {
    const query = Object.entries({forDate:ctx.target.startsAt.slice(0,10), stationId:ctx.target.stationId,
      roomId:ctx.target.roomId, force_ts:String(Date.now())})
      .map(([key,value])=>encodeURIComponent(key)+'='+encodeURIComponent(value)).join('&');
    ctx.residencyPricingPolicyUrl = 'https://padlhub.su/api/advertising/split-payment-promo?' + query;
    ctx.step = 'residency_pricing_policy';
    msg.method = 'GET'; msg.url = ctx.residencyPricingPolicyUrl; msg.payload = undefined;
    msg.headers = {Accept:'application/json','Cache-Control':'no-store'};
    msg.requestTimeout = 5000; msg.followRedirects = false; msg.maxRedirects = 0;
    delete msg.error; delete msg.statusCode; delete msg.responseUrl;
    return out(0);
  }`);
}

export function commercialResidencyStatusNodes(z) {
  const url = '/lk/subscriptions/residency-status';
  const prefix = 'lk_residency_commercial_status';
  const ids = Object.fromEntries(['post','options','check','request','response','catch'].map(name => [name, prefix + '_' + name]));
  const base = (id, type, name, x, y, wires) => ({ id: ids[id], type, z, name, x, y, wires });
  const func = residencyContextSource() + '\n'
    + fs.readFileSync(new URL('../nodered_residency_booking_nodes/status.js', import.meta.url), 'utf8');
  new Function('msg', 'node', 'global', 'env', func);
  return [
    { ...base('post', 'http in', 'POST ' + url, 350, 1280, [[ids.check]]), url, method: 'post', upload: false },
    { ...base('options', 'http in', 'OPTIONS ' + url, 350, 1320, [[ids.check]]), url, method: 'options', upload: false },
    { ...base('check', 'function', 'Verify paid Residency window', 650, 1280, [[ids.request], [ids.response]]),
      func, outputs: 2, timeout: 0, noerr: 0, initialize: '', finalize: '', libs: [] },
    { ...base('request', 'http request', 'Refresh Residency evidence from CUP', 950, 1240, [[ids.check]]),
      method: 'use', ret: 'obj', paytoqs: 'ignore', url: '', tls: '', persist: false, insecureHTTPParser: false,
      authType: '', senderr: true, headers: [] },
    { ...base('response', 'http response', 'Residency status response', 950, 1320, []), statusCode: '', headers: {} },
    { ...base('catch', 'catch', 'Residency status request error', 650, 1240, [[ids.check]]),
      scope: [ids.request], uncaught: false },
  ];
}
