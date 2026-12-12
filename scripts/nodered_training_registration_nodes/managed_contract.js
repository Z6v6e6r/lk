const trManagedRequest = (v, c) => {
  if (!trKeys(v, 'contractVersion,action,exerciseId,stationId,typeId,directionId,subscriptionProductId,visits,quote')
    || v.contractVersion !== 1 || v.action !== 'BOOK_GROUP_TRAINING'
    || ![v.exerciseId, v.stationId, v.subscriptionProductId].every(trId)
    || !trPositive(v.typeId) || !trPositive(v.directionId) || ![0, 1].includes(v.visits)
    || trPublicId(v.exerciseId) !== c.target_id
    || !trKeys(v.quote, 'productId,startsAt,durationMinutes,basePriceMinor,amountMinor,discountPercent')) return null;
  const { productId, startsAt, durationMinutes, basePriceMinor, amountMinor, discountPercent } = v.quote;
  if (!trId(productId) || !trIso(startsAt) || trMoscowDate(startsAt) !== c.date_hint
    || !trPositive(durationMinutes) || !trPositive(basePriceMinor) || basePriceMinor > 1000000
    || !Number.isSafeInteger(amountMinor) || amountMinor < 0 || amountMinor > basePriceMinor
    || !Number.isInteger(discountPercent) || discountPercent < 0 || discountPercent > 100) return null;
  return { contractVersion: 1, action: v.action, exerciseId: v.exerciseId, stationId: v.stationId,
    typeId: v.typeId, directionId: v.directionId, subscriptionProductId: v.subscriptionProductId,
    visits: v.visits, quote: { productId, startsAt, durationMinutes, basePriceMinor, amountMinor, discountPercent } };
};
