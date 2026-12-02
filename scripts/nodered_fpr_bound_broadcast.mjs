// Upgrade seams in the already cancellation-aware broadcast functions.
const generationPattern = String.raw`/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z:[a-f0-9]{16}$/i`;
const replaceOnce = (source, before, after) => {
  if (source.split(before).length !== 2) throw Error("FPR_BOUND_BROADCAST_FUNCTION_SHAPE");
  return source.replace(before, () => after);
};

export function bindFprBroadcast(source, kind) {
  const change = (before, after) => { source = replaceOnce(source, before, after); };
  if (kind === "prepare") {
    const marker = "msg._tournamentBroadcast = {";
    change(marker, `const query = isObj(msg.req?.query) ? msg.req.query : {};
const owns = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const hasBodyBinding = owns(body, "protocol");
const hasQueryBinding = owns(query, "protocolKind") || owns(query, "protocolGeneration");
let protocol;
if (hasBodyBinding || hasQueryBinding) {
  const value = action === "status" && !hasBodyBinding
    ? { kind: query.protocolKind, generation: query.protocolGeneration }
    : action !== "status" && !hasQueryBinding ? body.protocol : null;
  if (!isObj(value) || Object.keys(value).length !== 2 || value.kind !== "fpr_6x25"
      || typeof value.generation !== "string" || !${generationPattern}.test(value.generation)) {
    return respond(400, "FPR_BROADCAST_PROTOCOL_INVALID", "Откройте актуальный протокол турнира.");
  }
  protocol = { kind: value.kind, generation: value.generation };
}

${marker}
  ...(protocol ? { protocol } : {}),`);
  } else if (kind === "route") {
    const originalLookup = 'const tournament = rows.find((row) => isObj(row) && toStr(row.tournamentId) === context?.tournamentId) || null;';
    change(originalLookup, `const matches = rows.filter((row) => isObj(row) && toStr(row.tournamentId) === context?.tournamentId);
const tournament = matches[0] || null;
const isFpr = (row) => row?.tournamentType === "fpr_6x25" || isObj(row?.params?.fpr6x25);`);
    const oldBinding = 'const fprProtocolGeneration = tournament.tournamentType === "fpr_6x25" ? tournament.params?.fprProtocolGeneration : undefined;';
    change(oldBinding, `const fpr = isFpr(tournament);
const protocol = context.protocol;
if ((protocol || matches.some(isFpr)) && matches.length !== 1) {
  return respond(409, "FPR_BROADCAST_PROTOCOL_UNVERIFIED", "Не удалось подтвердить единственный протокол турнира.");
}
if (fpr && !protocol) {
  return respond(409, "FPR_BROADCAST_PROTOCOL_REQUIRED", "Обновите страницу и откройте актуальный протокол турнира.");
}
if (protocol && (!fpr || tournament.tournamentType !== "fpr_6x25" || protocol.kind !== "fpr_6x25"
    || typeof protocol.generation !== "string" || !${generationPattern}.test(protocol.generation)
    || tournament.params?.fprProtocolGeneration !== protocol.generation)) {
  return respond(409, "FPR_BROADCAST_PROTOCOL_CHANGED", "Протокол ФПР изменился. Откройте его заново.");
}
const fprProtocolGeneration = fpr ? protocol.generation : undefined;
const stationField = useSavedBroadcastStation ? "params.broadcast.stationId"
  : toStr(tournament.params?.stationId) === stationId ? "params.stationId"
  : toStr(tournament.stationId) === stationId ? "stationId"
  : toStr(tournament.studioId) === stationId ? "studioId"
  : toStr(tournament.studio?.id) === stationId ? "studio.id" : null;
if (fpr && ((tournament._id === null || tournament._id === undefined) || !stationField)) {
  return respond(409, "FPR_BROADCAST_PROTOCOL_UNVERIFIED", "Сервер не подтвердил запись протокола и станцию.");
}`);
    const statusBranch = 'if (context.action === "status" && operationInProgress) {';
    change(statusBranch, `if (fpr && context.action === "status") {
  const active = savedBroadcast.active === true || savedStatus !== "inactive";
  const uncertain = isTransitionState && !operationInProgress;
  msg.statusCode = 200;
  msg.headers = { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
  msg.payload = { ok: true, tournamentId: context.tournamentId, stationId, protocol, active,
    status: savedStatus, requestedTarget: safeRequestedTarget, activeTargets: savedActiveTargets,
    selectionRequired: isTargetSelectionStation, partial: savedStatus === "partial", operationInProgress,
    operationLeaseUntil: savedOperationLeaseUntil, recoveryRequired: uncertain || recoveryRequired,
    message: uncertain ? "Состояние экрана не подтверждено. Выполните остановку для текущего протокола." : null,
    updatedAt: toStr(savedBroadcast.updatedAt) };
  return [null, null, msg];
}
${statusBranch}`);
    change('requestedTarget: null, activeTargets: [], selectionRequired:', 'requestedTarget: null, activeTargets: [], protocol, selectionRequired:');
    change('  stationFilterField: toStr(tournament.params?.stationId) === stationId',
      '  stationFilterField: fpr ? stationField : toStr(tournament.params?.stationId) === stationId');
    const beforeDispatch = 'delete msg.statusCode;\nif ((claimRequired && context.action === "start")';
    change(beforeDispatch, `if (fpr) {
  const observed = tournament.params?.broadcast;
  commandContext.persistenceFilter = {
    ...commandContext.persistenceFilter,
    "params.broadcast": observed === undefined ? { $exists: false } : { $eq: observed, $exists: true },
  };
}
${beforeDispatch}`);
  } else if (kind === "dispatch") {
    change('"params.stationId", "stationId", "studioId", "studio.id"].includes(stationFilterField)',
      '"params.stationId", "stationId", "studioId", "studio.id", "params.broadcast.stationId"].includes(stationFilterField)');
    const pending = 'if (context.claimStage === "pending") {';
    change(pending, `const boundFpr = Boolean(context.protocol || context.fprProtocolGeneration);
if (boundFpr && (context.protocol?.kind !== "fpr_6x25"
    || typeof context.fprProtocolGeneration !== "string"
    || context.protocol.generation !== context.fprProtocolGeneration
    || !${generationPattern}.test(context.fprProtocolGeneration)
    || context.tournamentMongoId == null || !context.stationFilterField
    || !["start", "stop"].includes(context.action))) {
  return respond(409, "FPR_BROADCAST_PROTOCOL_UNVERIFIED", "Не удалось подтвердить команду текущего протокола.");
}
${pending}`);
    change('    || Boolean(value.codeName)', '    || Boolean(value.codeName)\n    || (boundFpr && (Boolean(value.writeConcernError)\n      || (Array.isArray(value.writeConcernErrors) && value.writeConcernErrors.length > 0)))');
    const dispatchAck = '  if (modifiedCount === 1) {';
    change(dispatchAck, `  const boundReceipt = !boundFpr || (matchedCount === 1 && candidates.some((value) =>
    value.acknowledged === true && value.matchedCount === 1 && value.modifiedCount === 1));
  if (boundFpr && modifiedCount === 1 && (!boundReceipt || !(Date.parse(context.operationLeaseUntil) > Date.now()))) {
    return respond(503, "TOURNAMENT_BROADCAST_CLAIM_FAILED", "Сервер не подтвердил действующее резервирование трансляции");
  }
${dispatchAck}`);
    change('    ...(claimStop ? context.persistenceFilter : {',
      '    ...(boundFpr ? context.persistenceFilter : {}),\n    ...(claimStop ? {} : {');
    change('|| (claimStop && !isObj(context.persistenceFilter))) {',
      '|| (boundFpr && !isObj(context.persistenceFilter))) {');
  } else if (kind === "aggregate") {
    const compensation = '  const compensationTargets = context.commandTargets;';
    change(compensation, `  if (context.fprProtocolGeneration) {
    // Keep the durable starting claim. An uncertain device result requires a new bound stop.
    return respond(502, "TOURNAMENT_BROADCAST_UPSTREAM_FAILED",
      "Запуск не подтверждён. Проверьте состояние текущего протокола перед остановкой.");
  }
${compensation}`);
  } else if (kind === "persist") {
    const filter = 'const filter = isObj(context.persistenceFilter)';
    change(filter, `if ((context.protocol || context.fprProtocolGeneration) && (context.claimStage !== "claimed"
    || context.protocol?.kind !== "fpr_6x25" || typeof context.fprProtocolGeneration !== "string"
    || context.protocol.generation !== context.fprProtocolGeneration || !isObj(context.persistenceFilter))) {
  return respond(409, "FPR_BROADCAST_PROTOCOL_UNVERIFIED", "Не удалось подтвердить результат текущего протокола.");
}
${filter}`);
    change('{ upsert: false, maxTimeMS: 5000 }', '{ upsert: false, maxTimeMS: 5000, ...(context.fprProtocolGeneration ? { writeConcern: { w: "majority" } } : {}) }');
  } else {
    throw Error("FPR_BOUND_BROADCAST_KIND");
  }
  return source;
}
