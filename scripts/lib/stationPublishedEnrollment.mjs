import { smIdentity, smId, smLifetime, smMongoIdentity, smRows, smTransition } from './stationMembershipLifetime.mjs';

export function hasStationMembershipState(community) {
  return Boolean(community && (Object.hasOwn(community, 'stationMembershipLifetime') ||
    Object.hasOwn(community, 'communityMessageOutbox')));
}

// A verified published tournament may add a first-time station member. An old
// enrollment or roster scan has no admission proof for a removed member.
export function stationPublishedEnrollmentBlock(community, playerId, { lifetimeEnabled = false } = {}) {
  if (community?.communityType !== 'STATION') {
    return hasStationMembershipState(community) ? 'STATION_MEMBERSHIP_MANAGED' : null;
  }
  if (!smMongoIdentity(community) || !smId(playerId)) return 'STATION_MEMBERSHIP_IDENTITY_INVALID';
  if (Object.hasOwn(community, 'communityMessageOutbox') && !Object.hasOwn(community, 'stationMembershipLifetime')) {
    return 'STATION_MEMBERSHIP_STATE_INVALID';
  }
  try {
    const lifetime = smLifetime(community);
    const prior = lifetime.players.find(player => player.playerId === playerId);
    const member = smRows(community.members).some(row => smIdentity(row) === playerId);
    if (prior && (prior.state !== 'ACTIVE' || !member)) return 'STATION_MEMBERSHIP_ADMISSION_REQUIRED';
    if (lifetimeEnabled && !member) return 'STATION_MEMBERSHIP_ADMISSION_REQUIRED';
  } catch {
    return 'STATION_MEMBERSHIP_STATE_INVALID';
  }
  return null;
}

export function bindStationPublishedEnrollment(community, playerId, mutation, options) {
  const blocked = stationPublishedEnrollmentBlock(community, playerId, options);
  if (blocked) throw new Error(blocked);
  // Preserve all original identity and ban predicates and check the very same
  // row snapshot; neither a roster edit nor a stream update can be overwritten.
  const filter = {
    $and: [
      mutation.filter,
      { _id: community._id, $expr: { $eq: ['$$ROOT', { $literal: community }] } },
    ],
  };
  if (!Object.hasOwn(community, 'stationMembershipLifetime')) return { filter, update: mutation.update };
  const lifetime = smTransition(community, playerId, 'ACTIVE');
  const update = [...mutation.update, { $set: { stationMembershipLifetime: { $literal: lifetime } } }];
  return { filter, update };
}
