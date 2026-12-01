// Embedded verbatim in the booking gateway and advisory preview. No I/O here.
export const RESIDENCY_PRODUCT_ID = '4037a3a3-e551-4f9a-a9db-1410e46b8635';
export const RESIDENCY_BOOKING_COMPATIBILITY = Object.freeze({adapterId:'LK1_RESIDENCY_BOOKING',contractVersion:1,
  capabilityDigest:'sha256:1311a8250083728a2912793d8b6f32ca2d8145920b48c3fbf64280cd0e5da42e'});

// Only these five residency settings can use process/flow environment. Explicit globals fail closed.
export function residencySetting(key, globalRead, envRead) {
  const keys={subscriptions_residency_booking_enabled:'SUBSCRIPTIONS_RESIDENCY_BOOKING_ENABLED',
    subscriptions_residency_preview_enabled:'SUBSCRIPTIONS_RESIDENCY_PREVIEW_ENABLED',
    subscriptions_runtime_environment:'SUBSCRIPTIONS_RUNTIME_ENVIRONMENT',
    subscriptions_runtime_api_base_url:'SUBSCRIPTIONS_RUNTIME_API_BASE_URL',
    subscriptions_runtime_context_integration_token:'SUBSCRIPTIONS_RUNTIME_CONTEXT_INTEGRATION_TOKEN'};
  if (!Object.prototype.hasOwnProperty.call(keys,key)) return undefined;
  const value=globalRead(key);
  return value===undefined || value===null ? envRead(keys[key]) : value;
}

export function residencyTransportConfig(read, mode='booking') {
  if (!['booking','preview'].includes(mode)) return null;
  const preview=mode==='preview'?read('subscriptions_residency_preview_enabled'):undefined;
  const enabled=preview===undefined || preview===null ? read('subscriptions_residency_booking_enabled') : preview;
  if (![true,'true','1','yes'].includes(enabled)
    || read('subscriptions_runtime_environment') !== 'PROD'
    || read('subscriptions_runtime_api_base_url') !== 'https://padlhub.su/api') return null;
  const token=read('subscriptions_runtime_context_integration_token');
  return typeof token==='string' && token.length>=32
    ? {url:'https://padlhub.su/api/internal/subscriptions/residency-booking-refresh',token} : null;
}

export const RESIDENCY_TOURNAMENT_COMPATIBILITY = Object.freeze({adapterId:'LK1_RESIDENCY_BOOKING',contractVersion:2,
  capabilityDigest:'sha256:63be8d476b73583c8b80f55cf7016abe571a2b8159dbb7e8db2f07010f614104'});

const residencyFprEventTypes = ['viva:direction:5278:type:839', 'viva:direction:5280:type:1013'];
const residencyFprDurations = [60, 90, 120];
const residencyProofId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{2,199}$/.test(value);
const residencyDigest = value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
const residencyInstant = value => {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : NaN;
};
const exactResidencyFields = (object, keys) => object && typeof object === 'object' && !Array.isArray(object)
  && Object.keys(object).sort().join() === [...keys].sort().join();
const exactResidencyList = (actual, expected) => Array.isArray(actual) && actual.length === expected.length
  && expected.every((value, index) => actual[index] === value);
const fprBindingFields = ['publicationId','policyVersion','policyDigest','dictionaryRevision','effectiveAt','ruleId','externalEventTypeId'];

function residencyFprBindingValid(value, target, purchaseVersion) {
  return exactResidencyFields(value, fprBindingFields) && [1,2].includes(purchaseVersion)
    && value.policyVersion === 3 && residencyProofId(value.publicationId) && residencyDigest(value.policyDigest)
    && residencyProofId(value.dictionaryRevision) && residencyProofId(value.ruleId)
    && target?.category === 'TOURNAMENT' && value.externalEventTypeId === target.externalEventTypeId
    && residencyFprEventTypes.includes(value.externalEventTypeId) && residencyFprDurations.includes(target.durationMinutes)
    && Number.isFinite(residencyInstant(value.effectiveAt))
    && residencyInstant(target.startsAt) >= residencyInstant(value.effectiveAt);
}

function residencyExistingFprBinding(value, context, purchasedAt, now, target) {
  const fields = ['schemaVersion','subscriptionInstanceId','sourcePublicationId','sourcePolicyDigest','publicationId',
    'policyVersion','policyDigest','mappingId','dictionaryRevision','effectiveAt','ruleId','externalEventTypeIds',
    'durationMinutes','percentage'];
  if (!exactResidencyFields(value, fields) || value.schemaVersion !== 1
    || value.subscriptionInstanceId !== context.subscriptionInstanceId
    || value.sourcePublicationId !== context.evidence.publicationId || value.sourcePolicyDigest !== context.policyDigest
    || value.publicationId === value.sourcePublicationId || value.mappingId !== context.evidence.mappingId
    || !exactResidencyList(value.externalEventTypeIds, residencyFprEventTypes)
    || !exactResidencyList(value.durationMinutes, residencyFprDurations) || value.percentage !== 50) return null;
  const effectiveAt = residencyInstant(value.effectiveAt);
  if (!Number.isFinite(effectiveAt) || effectiveAt > now || purchasedAt >= effectiveAt) return null;
  const binding = Object.fromEntries(fprBindingFields.map(key => [key,
    key === 'externalEventTypeId' ? target.externalEventTypeId : value[key]]));
  return residencyFprBindingValid(binding, target, context.policy.policyVersion) ? binding : null;
}

// Durable operation identity survives a lost response, entitlement expiry and flag-off.
// This is not an admission check; new provider writes still require the fresh context.
export function residencyStoredBinding(quote, clientSubscriptionId) {
  const keys=['providerProductId','subscriptionInstanceId','clientSubscriptionId','policyVersion','policyDigest','mappingId','publicationId','activeFrom','activeTo'];
  const b=quote?.residencyBinding;
  if (b && Object.prototype.hasOwnProperty.call(b,'existingFpr')) keys.push('existingFpr');
  if (!b || typeof b!=='object' || Array.isArray(b) || Object.keys(b).sort().join()!==[...keys].sort().join()
    || b.providerProductId!==RESIDENCY_PRODUCT_ID || b.clientSubscriptionId!==clientSubscriptionId
    || !Number.isSafeInteger(b.policyVersion) || b.policyVersion<1
    || !/^sha256:[a-f0-9]{64}$/.test(b.policyDigest)
    || ['subscriptionInstanceId','clientSubscriptionId','mappingId','publicationId'].some(k=>!residencyProofId(b[k]))) return null;
  const from=Date.parse(b.activeFrom),to=Date.parse(b.activeTo);
  if (!Number.isFinite(from) || !Number.isFinite(to) || new Date(from).toISOString()!==b.activeFrom
    || new Date(to).toISOString()!==b.activeTo || ![30*86400000,30*86400000-1].includes(to-from)) return null;
  if (keys.includes('existingFpr') && (!residencyFprBindingValid(b.existingFpr,quote.target,b.policyVersion)
    || quote.rule?.tournamentDiscountPercent!==50 || b.existingFpr.publicationId===b.publicationId
    || from>=residencyInstant(b.existingFpr.effectiveAt) || residencyInstant(quote.target.startsAt)+quote.target.durationMinutes*60000>to)) return null;
  return Object.fromEntries(keys.map(k=>[k,k==='existingFpr'
    ? Object.fromEntries(fprBindingFields.map(field=>[field,b[k][field]])) : b[k]]));
}

export function validateResidencyBookingContext(value, clientSubscriptionId, now, target = null, action = null) {
  const fail = () => { throw new Error('RESIDENCY_BOOKING_CONTEXT_INVALID'); };
  const obj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const id = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{2,199}$/.test(v);
  const instant = v => typeof v === 'string' && new Date(Date.parse(v)).toISOString() === v ? Date.parse(v) : NaN;
  const same = (a,b) => Array.isArray(a) && a.length === b.length && [...a].sort().every((v,i)=>v === [...b].sort()[i]);
  try {
    const c=value.context, p=c.policy, i=c.instance, e=c.evidence, compatibility=value.runtimeCompatibility;
    const rules=p.benefitRules.filter(r=>r.enabled);
    const tournament=rules.find(r=>r.category==='TOURNAMENT');
    const expectedCompatibility=tournament ? RESIDENCY_TOURNAMENT_COMPATIBILITY : RESIDENCY_BOOKING_COMPATIBILITY;
    const observed=instant(value.observedAt), until=instant(value.validUntil), purchase=instant(value.purchasedAt);
    const expiry=purchase+30*86400000;
    if (!obj(value) || value.schemaVersion !== 1 || value.contextKind !== 'RESIDENCY_BOOKING_CONTEXT'
      || value.providerProductId !== RESIDENCY_PRODUCT_ID || c.schemaVersion !== 1
      || Object.keys(expectedCompatibility).some(k=>compatibility[k]!==expectedCompatibility[k])
      || !Number.isFinite(now) || observed>now || until<=now || until-observed>30000 || until<=observed
      || !Number.isFinite(observed) || !Number.isFinite(until)
      || c.clientSubscriptionId !== clientSubscriptionId || !id(c.subscriptionInstanceId)
      || i.subscriptionInstanceId !== c.subscriptionInstanceId || i.subscriptionTypeId !== p.subscriptionTypeId
      || !id(p.subscriptionTypeId) || i.policyVersion !== p.policyVersion || !Number.isSafeInteger(p.policyVersion) || p.policyVersion<1
      || !/^sha256:[a-f0-9]{64}$/.test(c.policyDigest) || p.runtimeSchemaVersion!==1 || p.status!=='PUBLISHED'
      || !Number.isFinite(instant(p.effectiveAt)) || instant(p.effectiveAt)>now
      || i.state!=='ACTIVE' || i.frozenUntil || i.noShowBlockedUntil
      || !Number.isFinite(instant(i.activeFrom)) || !Number.isFinite(instant(i.activeTo))
      || instant(i.activeFrom)>now || instant(i.activeTo)<=now || instant(i.activeTo)<=instant(i.activeFrom)
      || !Number.isFinite(purchase) || instant(i.activeFrom)!==purchase || ![expiry,expiry-1].includes(instant(i.activeTo)) || until>instant(i.activeTo)
      || !id(e.mappingId) || !id(e.publicationId) || !Number.isSafeInteger(e.mappingRevision) || e.mappingRevision<1
      || !Number.isSafeInteger(e.instanceRevision) || e.instanceRevision<1
      || ['mappingVerifiedAt','publishedAt','instanceAsOf'].some(k=>!Number.isFinite(instant(e[k])) || instant(e[k])>now)
      || p.lifecycle.validityDays!==30 || p.lifecycle.activationMode!=='PURCHASE'
      || p.lifecycle.activationWindowDays!==0 || p.lifecycle.fixedActivationAt!==null || p.lifecycle.allowBookingsAfterExpiry!==false
      || p.activeServicesLimit.enabled!==false || p.activeServicesLimit.max!==null
      || p.bookingWindow.enabled!==false || p.bookingWindow.days!==null || p.dailyUsageLimit!==0
      || ['60','90','120'].some(k=>p.usageUnitsByDuration[k]!==0)
      || p.usage.weeklyUsageLimit!==null || p.usage.monthlyUsageLimit!==null || p.usage.maxFutureBookings!==null
      || p.usage.minHoursBetweenUses!==0 || p.usage.blackoutDates.length!==0
      || !p.createGame.enabled || !same(p.createGame.durationsMinutes,[60,90,120])
      || !p.joinGame.enabled || p.joinGame.minDurationMinutes!==60 || p.joinGame.maxDurationMinutes!==120) fail();
    const access=p.stationAccessRules;
    if (access.length!==1 || access[0].enabled!==true || access[0].selector.kind!=='ALL_STATIONS'
      || access[0].selector.stationIds.length || access[0].surcharge.kind!=='NONE' || access[0].surcharge.amountMinor!==0) fail();
    const game=rules.find(r=>r.category==='GAME'), training=rules.find(r=>r.category==='GROUP_TRAINING');
    if (rules.length!==(tournament?3:2) || !game || !training
      || (tournament && (!same(tournament.actions,['BOOK_TOURNAMENT']) || tournament.percentage!==50
        || tournament.allStations!==true || tournament.stationIds.length))
      || !same(game.actions,['CREATE_GAME','JOIN_GAME'])
      || !same(training.actions,['BOOK_GROUP_TRAINING']) || game.percentage!==30 || training.percentage!==50
      || game.allStations!==true || training.allStations!==true || game.stationIds.length || training.stationIds.length
      || rules.some(r=>r.kind!=='PERCENT_DISCOUNT' || r.valueMinor!==null || r.partialPrice!==null
        || r.productTypeIds.length || !same(r.durationMinutes,[60,90,120]) || !r.externalEventTypeIds.length)) fail();
    if (target) {
      const category={CREATE_GAME:'GAME',JOIN_GAME:'GAME',BOOK_GROUP_TRAINING:'GROUP_TRAINING',BOOK_TOURNAMENT:'TOURNAMENT'}[action];
      const starts=instant(target.startsAt), ends=starts+target.durationMinutes*60000;
      const rule=rules.find(r=>r.category===category && r.actions.includes(action));
      if (target.resolutionSource!=='SERVER' || target.category!==category || !rule
        || !id(target.stationId) || !rule.externalEventTypeIds.includes(target.externalEventTypeId)
        || !rule.durationMinutes.includes(target.durationMinutes) || !Number.isFinite(starts) || starts<=now
        || starts<instant(i.activeFrom) || ends>instant(i.activeTo)) fail();
    }
    return {rule:{productId:RESIDENCY_PRODUCT_ID,maxActiveBookings:Number.MAX_SAFE_INTEGER,freeGameMinutesPerDay:0,
      gameOverageDiscountPercent:30,groupTrainingDiscountPercent:50,tournamentDiscountPercent:tournament?50:0},
      binding:{providerProductId:RESIDENCY_PRODUCT_ID,subscriptionInstanceId:c.subscriptionInstanceId,
        clientSubscriptionId,policyVersion:p.policyVersion,policyDigest:c.policyDigest,mappingId:e.mappingId,
        publicationId:e.publicationId,activeFrom:i.activeFrom,activeTo:i.activeTo},validUntil:until};
  } catch { fail(); }
}

export function validateResidencyQuoteContext(value, clientSubscriptionId, now, target = null, action = null) {
  if (action !== 'BOOK_TOURNAMENT' || !target || !value?.existingFprBenefit) {
    return validateResidencyBookingContext(value,clientSubscriptionId,now,target,action);
  }
  const proof=validateResidencyBookingContext(value,clientSubscriptionId,now);
  if (proof.rule.tournamentDiscountPercent) {
    return validateResidencyBookingContext(value,clientSubscriptionId,now,target,action);
  }
  const existingFpr=residencyExistingFprBinding(value.existingFprBenefit,value.context,
    residencyInstant(value.purchasedAt),now,target);
  const startsAt=residencyInstant(target.startsAt);
  if (!existingFpr || target.resolutionSource!=='SERVER' || !residencyProofId(target.stationId)
    || startsAt<=now || startsAt<residencyInstant(proof.binding.activeFrom)
    || startsAt+target.durationMinutes*60000>residencyInstant(proof.binding.activeTo)) {
    throw new Error('RESIDENCY_BOOKING_CONTEXT_INVALID');
  }
  return {...proof,rule:{...proof.rule,tournamentDiscountPercent:50},
    binding:{...proof.binding,existingFpr}};
}
