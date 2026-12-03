function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw Error("FPR_CANCEL_BROADCAST_SHAPE");
  return source.replace(before, () => after);
}

export function guardFprBroadcast(source, kind) {
  const identity = 'Object.assign(filter, { tournamentType: "fpr_6x25", "params.fprProtocolGeneration": context.fprProtocolGeneration });';
  if (kind === "route") {
    const selection = "const isTargetSelectionStation = Boolean(targetSelectionProfile);";
    source = replaceOnce(source, selection, `${selection}
const fprProtocolGeneration = tournament.tournamentType === "fpr_6x25" ? tournament.params?.fprProtocolGeneration : undefined;
const claimRequired = isTargetSelectionStation || Boolean(fprProtocolGeneration);`);
    const mongoId = "  tournamentMongoId: tournament._id ?? null,";
    source = replaceOnce(source, mongoId, `${mongoId}
  fprProtocolGeneration,`);
    source = replaceOnce(source, 'context.action === "start" && isTargetSelectionStation && savedBroadcast.active', 'context.action === "start" && claimRequired && savedBroadcast.active');
    source = replaceOnce(source, 'context.action === "stop" && isTargetSelectionStation && operationInProgress', 'context.action === "stop" && claimRequired && operationInProgress');
    const targetCheck = `if (context.requestedTarget && !isTargetSelectionStation) {
  return respond(400, "BROADCAST_TARGET_NOT_ALLOWED", "Для этой станции выбор приставки недоступен");
}`;
    source = replaceOnce(source, targetCheck, `${targetCheck}
if (fprProtocolGeneration && context.action === "stop" && !savedBroadcastNeedsStation) {
  msg.statusCode = 200;
  msg.headers = { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
  msg.payload = { ok: true, tournamentId: context.tournamentId, stationId, active: false, status: "inactive",
    requestedTarget: null, activeTargets: [], selectionRequired: isTargetSelectionStation, partial: false,
    operationInProgress: false, operationLeaseUntil: null, recoveryRequired: false, message: null,
    updatedAt: toStr(savedBroadcast.updatedAt) };
  return [null, null, msg];
}`);
    source = replaceOnce(source, 'if ((isTargetSelectionStation && context.action === "stop") || context.action === "status") {', 'if ((claimRequired && context.action === "stop") || context.action === "status") {');
    // Generated stops use the observed state, including absent operation IDs.
    source = replaceOnce(source, '  if (context.action === "stop") {\n    persistenceFilter', '  if (context.action === "stop" && !fprProtocolGeneration) {\n    persistenceFilter');
    return replaceOnce(source, 'if (isTargetSelectionStation && context.action === "start") {',
      'if ((claimRequired && context.action === "start") || (fprProtocolGeneration && context.action === "stop")) {');
  }
  if (kind === "dispatch") {
    const filter = "  const filter = { tournamentId: context.tournamentId };";
    source = replaceOnce(source, filter, `${filter}
  if (context.fprProtocolGeneration) ${identity}`);
    source = replaceOnce(source, 'if (context.action !== "start" || context.selectionRequired !== true) {',
      `const claimStop = context.action === "stop" && Boolean(context.fprProtocolGeneration);
if (!claimStop && (context.action !== "start" || (context.selectionRequired !== true && !context.fprProtocolGeneration))) {`);
    source = replaceOnce(source, 'if (activeTargets.length === 0 || activeTargets.length !== commandTargets.length) {',
      `const validTargets = context.selectionRequired === true
  ? activeTargets.length > 0 && activeTargets.length === commandTargets.length
  : commandTargets.length === 1 && commandTargets[0]?.key === "default" && Boolean(toStr(commandTargets[0]?.boxId));
if (!validTargets || (context.fprProtocolGeneration && !context.tournamentMongoId) || (claimStop && !isObj(context.persistenceFilter))) {`);
    source = replaceOnce(source, '"params.broadcast.status": "starting",', '"params.broadcast.status": context.claimStatus,');
    source = replaceOnce(source, '  claimStage: "pending",', '  claimStage: "pending",\n  claimStatus: claimStop ? "stopping" : "starting",');
    source = replaceOnce(source, '    ...identityFilter(context),\n    "params.broadcast.active": { $ne: true },\n    "params.broadcast.status": { $nin: ["starting", "stopping"] },',
      `    ...(claimStop ? context.persistenceFilter : {
      "params.broadcast.active": { $ne: true },
      "params.broadcast.status": { $nin: ["starting", "stopping"] },
    }),
    ...identityFilter(context),`);
    source = replaceOnce(source, '        status: "starting",', '        status: claimedContext.claimStatus,');
    source = replaceOnce(source, '  { upsert: false, maxTimeMS: 5000 },',
      '  { upsert: false, maxTimeMS: 5000, ...(context.fprProtocolGeneration ? { writeConcern: { w: "majority" } } : {}) },');
    return replaceOnce(source, '? { tournament_id: context.tournamentId }', `? {
          tournament_id: context.tournamentId,
          ...(context.fprProtocolGeneration && context.selectionRequired !== true && context.publishedCommunities?.length
            ? {
                ...(context.ratingCommunityId ? { community_id: context.ratingCommunityId, rating_community_id: context.ratingCommunityId } : {}),
                published_communities: context.publishedCommunities.map(row => ({ community_id: row.communityId, role: row.role })),
              }
            : {}),
        }`);
  }
  if (kind === "aggregate") {
    source = replaceOnce(source, 'if (context.selectionRequired !== true && successfulKeys.length === 0) {',
      'if (context.selectionRequired !== true && successfulKeys.length === 0 && context.claimStage !== "claimed") {');
    source = replaceOnce(source, 'if (failedKeys.length === expectedKeys.length && context.selectionRequired !== true) {',
      'if (failedKeys.length === expectedKeys.length && context.selectionRequired !== true && context.claimStage !== "claimed") {');
    return replaceOnce(source, 'message: "Не удалось запустить трансляцию на всех приставках. Приставки остановлены",',
      `message: context.selectionRequired === true
          ? "Не удалось запустить трансляцию на всех приставках. Приставки остановлены"
          : "Приставки не подтвердили запуск трансляции",`);
  }
  if (kind === "persist") {
    const filter = '  : { tournamentId: context.tournamentId };';
    return replaceOnce(source, filter, `${filter}
if (context.fprProtocolGeneration) ${identity}`);
  }
  throw Error("FPR_CANCEL_BROADCAST_KIND");
}
