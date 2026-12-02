const replaceOnce = (source, before, after) => {
  if (source.split(before).length !== 2) throw Error("FPR_CANCEL_SOURCE_SHAPE");
  return source.replace(before, () => after);
};

/** Change only the protocol generation seams of the already deployed reducers. */
export function addFprProtocolGeneration(source, kind) {
  const marker = "// FPR_6X25_DISPATCH_V1 (" + kind + ")\n";
  const end = "// END FPR_6X25_DISPATCH_V1";
  if (source.split(marker).length !== 2 || source.split(end).length !== 2) throw Error("FPR_CANCEL_DISPATCH_" + kind);
  const start = source.indexOf(marker) + marker.length;
  const finish = source.indexOf(end);
  if (finish <= start) throw Error("FPR_CANCEL_DISPATCH_" + kind);
  let dispatch = source.slice(start, finish);
  const replace = (before, after) => { dispatch = replaceOnce(dispatch, before, after); };
  if (kind === "prepare") {
    replace("    delete projected.params.broadcast;", `    delete projected.params.broadcast;
    delete projected.params.fprProtocolGeneration;
    delete projected.params.fprCancelledGeneration;
    const organizerId = msg._verifiedFprOrganizerId;
    delete msg._verifiedFprOrganizerId;`);
    replace("    const linked = Boolean(sourceId);", `    const linked = Boolean(sourceId);
    if (linked && typeof organizerId === "string" && organizerId && typeof msg._msgid === "string" && msg._msgid) {
      document.organizer = { ...document.organizer, id: organizerId };
      projected.params.fprProtocolGeneration = document.updatedAt + ":" + msg._msgid;
    }`);
    replace("{ $or: [{ tournamentId: sourceId },", '{ $or: [{ _id: "tournament:" + sourceId }, { tournamentId: sourceId },');
    replace("{ $or: [{ tournamentId: id },", '{ $or: [{ _id: "tournament:" + id }, { tournamentId: id },');
    const genericCreate = "  const outputs = (() => {";
    replace(genericCreate, `  const claimedCancellation = msg.payload?.params?.fprCancelledGeneration;
  const expectedCancellation = typeof claimedCancellation === "string" ? claimedCancellation : null;
  if (claimedCancellation !== undefined || msg.payload?.params?.fprProtocolGeneration !== undefined) {
    const params = { ...msg.payload.params };
    delete params.fprCancelledGeneration;
    delete params.fprProtocolGeneration;
    msg.payload = { ...msg.payload, params };
  }
  const isCancelled = { $eq: ["$tournamentType", "cancelled_fpr_protocol"] };
  const wrongCancellation = expectedCancellation === null
    ? isCancelled
    : { $and: [
        { $ne: [{ $type: "$_id" }, "missing"] },
        { $or: [{ $not: [isCancelled] }, { $ne: ["$protocolCancellation.generation", { $literal: expectedCancellation }] }] },
      ] };
${genericCreate}`);
    replace('{ $or: [{ $eq: ["$tournamentType", "fpr_6x25"] }, { $ne: [{ $type: "$params.fpr6x25" }, "missing"] }] },',
      '{ $or: [{ $eq: ["$tournamentType", "fpr_6x25"] }, { $ne: [{ $type: "$params.fpr6x25" }, "missing"] }, wrongCancellation] },');
    replace("    msg.payload = { $setOnInsert: document };", `    const cancelledGeneration = fprBody.params?.fprCancelledGeneration;
    msg.payload = linked && projected.params.fprProtocolGeneration
      ? [msg.query, [{ $replaceWith: { $cond: [
          { $or: [
            { $eq: [{ $type: "$_id" }, "missing"] },
            { $and: [
              { $eq: ["$tournamentType", "cancelled_fpr_protocol"] },
              { $eq: ["$protocolCancellation.organizerId", { $literal: organizerId }] },
              { $eq: ["$protocolCancellation.generation", { $literal: typeof cancelledGeneration === "string" ? cancelledGeneration : null }] },
            ] },
          ] },
          { $mergeObjects: [
            { $literal: document },
            { $cond: [{ $eq: ["$tournamentType", "cancelled_fpr_protocol"] }, { protocolCancellation: "$protocolCancellation" }, {}] },
          ] },
          "$$ROOT",
        ] } }]]
      : { $setOnInsert: document };`);
  } else if (kind === "recalculate") {
    const readBody = "    const body = msg.req?.body || {};";
    replace(readBody, readBody + `
    const generation = fprTournament.params?.fprProtocolGeneration;
    const commandGeneration = body.params?.fprProtocolGeneration;
    if (generation && (commandGeneration !== undefined || fprTournament.protocolCancellation)
      && commandGeneration !== generation) throw new Error("FPR_PROTOCOL_CHANGED");`);
    const matchId = "    if (fprTournament._id) msg.mongoQuery._id = fprTournament._id;";
    replace(matchId, matchId + `
    msg.mongoQuery.tournamentType = "fpr_6x25";
    msg.mongoQuery["params.fprProtocolGeneration"] = generation ?? { $exists: false };`);
    replace('"FPR_EVENT_AMBIGUOUS"].includes(error.message)', '"FPR_EVENT_AMBIGUOUS", "FPR_PROTOCOL_CHANGED"].includes(error.message)');
  } else {
    throw Error("FPR_CANCEL_KIND");
  }
  let updated = source.slice(0, start) + dispatch + source.slice(finish);
  if (kind === "prepare" && source.includes("// tournament_auto_finish_prepare_v1:")) {
    updated = replaceOnce(updated, "    { $eq: [{ $type: '$_id' }, 'missing'] },\n    { $let: { vars: { created: expression }",
      "    { $or: [{ $eq: [{ $type: '$_id' }, 'missing'] }, { $eq: ['$tournamentType', 'cancelled_fpr_protocol'] }] },\n    { $let: { vars: { created: expression }");
    updated = replaceOnce(updated, "in: { $mergeObjects: ['$$created', {\n      params: { $mergeObjects: ['$$created.params', { $literal: { autoFinish: timing } }] },\n    }] }",
      "in: { $cond: [{ $eq: ['$$created.tournamentType', 'cancelled_fpr_protocol'] }, '$$created', { $mergeObjects: ['$$created', {\n      params: { $mergeObjects: ['$$created.params', { $literal: { autoFinish: timing } }] },\n    }] }] }");
  }
  return updated;
}
