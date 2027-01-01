// Embedded verbatim into the two booking routers and the preview. Only use
// server-read Viva rows. The event tariff's productId is NOT the plan id.
export function orbitVivaScope(subscription, instanceId, exercise, category, eventKey, stationId) {
  const eventError = 'LK1_ORBIT_EVENT_UNAVAILABLE';
  const stationError = 'LK1_ORBIT_STATION_UNAVAILABLE';
  const identityError = 'LK1_ORBIT_IDENTITY_UNRESOLVED';
  const text = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
  const present = value => value !== undefined && value !== null;
  const station = text(stationId);
  const instance = text(instanceId);
  if (!subscription || !instance || text(subscription.subscriptionId) !== instance
    || [subscription.clientSubscriptionId, subscription.id].filter(present).some(id => text(id) !== instance)) {
    return identityError;
  }
  if (category !== 'open_game') {
    const firstUse = subscription.status === 'NEW' && subscription.activationDate == null
      && subscription.expirationDate == null && subscription.visitsLeft > 0 && orbitVisitOffered(exercise, instance);
    if ((!firstUse && subscription.status !== 'ACTIVE') || subscription.holdUntil || subscription.frozenUntil
      || subscription.frozenAt || subscription.refundedAt || subscription.isFrozen === true
      || !Number.isSafeInteger(subscription.visitsLeft) || subscription.visitsLeft < 0
      || (subscription.variant != null && subscription.variant !== 'BY_VISITS')) return eventError;
  }
  const permits = (restricted, list, expected, normalize) => {
    if (restricted === false) return true;
    if (restricted !== true || !Array.isArray(list)) return false;
    const ids = list.map(row => normalize(row?.id));
    return ids.every(Boolean) && ids.includes(expected);
  };
  if (!station || !permits(subscription.hasStudioLimitation, subscription.availableStudios, station, text)) {
    return stationError;
  }
  const studios = [exercise?.studio?.id, exercise?.studioId].filter(present);
  if (!studios.length || studios.some(id => text(id) !== station)) return stationError;

  const pair = /^viva:direction:([1-9]\d*):type:([1-9]\d*)$/.exec(eventKey);
  const numeric = id => (typeof id === 'number' || typeof id === 'string')
    && /^[1-9]\d*$/.test(String(id)) && Number.isSafeInteger(Number(id)) ? String(id) : '';
  const agrees = (aliases, expected) => {
    const ids = aliases.filter(present).flatMap(value => typeof value === 'object'
      ? [value.id, value.uuid, value.value].filter(present) : [value]);
    return ids.length > 0 && ids.every(id => numeric(id) === expected);
  };
  if (!pair || !['open_game', 'group_training', 'tournament'].includes(category)
    || !agrees([exercise.direction, exercise.exerciseDirection, exercise.directionId, exercise.exerciseDirectionId], pair[1])
    || !agrees([exercise.type, exercise.exerciseType, exercise.serviceType, exercise.typeId, exercise.exerciseTypeId], pair[2])
    || !permits(subscription.hasDirectionLimitation, subscription.availableDirections, pair[1], numeric)
    || !permits(subscription.hasTypeLimitation, subscription.availableTypes, pair[2], numeric)) return eventError;
  // Only the open-game route has a four-player invariant. Group capacity is not a split size.
  if (category === 'open_game' && exercise.maxClientsCount !== 4) return eventError;

  // A time-restricted plan requires direct confirmation from Viva for this exercise.
  if ([subscription.hasDayLimitation, subscription.hasTimeRangeLimitation, subscription.hasDayTimeLimitation]
    .some(flag => present(flag) && flag !== false) && !orbitVisitOffered(exercise, instance)) return eventError;
  return null;
}

// A monetary discount can remain valid when there are no visits left.
// A visit, however, requires an unambiguous offer for this very instance.
export function orbitVisitOffered(exercise, instanceId) {
  const rows = exercise?.availableClientSubscriptions;
  if (!Array.isArray(rows) || typeof instanceId !== 'string' || !instanceId.trim()) return false;
  const instance = instanceId.trim().toLowerCase();
  const present = id => id != null;
  let matches = 0;
  for (const row of rows) {
    const aliases = [row?.clientSubscriptionId, row?.subscriptionId, row?.clientSubId,
      row?.clientSubscription?.id, row?.clientSubscription?.clientSubscriptionId, row?.clientSub?.id].filter(present);
    const ids = (aliases.length ? aliases : [row?.id, row?.uuid].filter(present))
      .map(value => typeof value === 'string' ? value.trim().toLowerCase() : '');
    if (!ids.includes(instance)) continue;
    if (ids.some(id => id !== instance) || ++matches > 1) return false;
  }
  return matches === 1;
}
