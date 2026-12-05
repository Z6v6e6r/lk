function levelQueueUuid(value) {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

function levelQueuePlan(game, bridge, projection) {
  const userId = projection.player.userId;
  const entryId = projection.waitlistEntryId;
  const promotion = projection.relation === "PARTICIPANT";
  const isSameCanonicalPlayer = (member) => member?.canonicalUserId === userId && member?.userId === userId;
  const identifiesPlayer = (member) => member?.canonicalUserId === userId || member?.userId === userId
    || member?.id === userId || (projection.player.legacyClientId &&
      (member?.id === projection.player.legacyClientId || member?.clientId === projection.player.legacyClientId));
  const waitlist = Array.isArray(game.waitlist) ? game.waitlist : [];
  const participants = Array.isArray(game.participants) ? game.participants : [];
  const matchingWaiting = waitlist.filter((member) => identifiesPlayer(member) || member?.waitlistEntryId === entryId);
  const matchingParticipants = participants.filter((member) => identifiesPlayer(member) || member?.waitlistEntryId === entryId);
  const activeMirror = (member) => isSameCanonicalPlayer(member) && member.waitlistEntryId === entryId
    && member.source === "CANONICAL_ROSTER" && member.status === "WAITLIST";
  const previousRevision = bridge.playerRevisions?.[userId];
  const commandRecorded = Array.isArray(bridge.commandIds) && bridge.commandIds.includes(projection.commandId);
  const empty = { mode: "hold" };
  const noOp = { mode: "no_op" };
  const sameGame = bridge.canonicalGameId === projection.canonicalGameId;
  const mutableSource = (Number.isSafeInteger(game.revision) && game.revision >= 1)
    || (typeof game.updatedAt === "string" && Number.isFinite(Date.parse(game.updatedAt)));
  const malformedRoster = (Object.hasOwn(game, "waitlist") && !Array.isArray(game.waitlist))
    || (Object.hasOwn(game, "participants") && !Array.isArray(game.participants));
  if (!levelQueueUuid(userId) || !levelQueueUuid(projection.canonicalGameId) || !levelQueueUuid(entryId)
    || !mutableSource || malformedRoster || game.archived === true || game.status !== "PAID") return promotion ? noOp : empty;
  if (promotion) {
    if (!sameGame || game.membershipMutation !== undefined) return noOp;
    if (commandRecorded && previousRevision === projection.aggregateRevision && matchingWaiting.length === 0
      && matchingParticipants.length === 1 && isSameCanonicalPlayer(matchingParticipants[0])
      && matchingParticipants[0].status === "CONFIRMED" && matchingParticipants[0].waitlistEntryId === entryId) {
      return { mode: "replay" };
    }
    if (!Number.isSafeInteger(previousRevision) || previousRevision >= projection.aggregateRevision
      || matchingWaiting.length !== 1 || !activeMirror(matchingWaiting[0])
      || matchingParticipants.length !== 0 || commandRecorded) return noOp;
    return { mode: "promote", row: matchingWaiting[0] };
  }
  if ((bridge.canonicalGameId && !sameGame) || game.membershipMutation !== undefined) return empty;
  if (sameGame && previousRevision === projection.aggregateRevision && matchingWaiting.length === 1
    && activeMirror(matchingWaiting[0]) && matchingParticipants.length === 0
    && (projection.replayed || commandRecorded)) return { mode: "replay" };
  // Without a current row, a historical WAITLIST replay could restore a removed or replaced
  // entry. The canonical owner may recover that case after an authoritative current read.
  if (projection.replayed || commandRecorded || matchingWaiting.length || matchingParticipants.length
    || (Number.isSafeInteger(previousRevision) && previousRevision >= projection.aggregateRevision)) return empty;
  return { mode: "waitlist" };
}
