const tournamentId = msg.req?.query?.tournamentId;
if (typeof tournamentId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(tournamentId)) {
  msg.statusCode = 400;
  msg.payload = { error: "FPR_CANCEL_INVALID", message: "Укажите корректный турнир." };
  return [null, msg];
}
msg.payload = [
  { _id: "tournament:" + tournamentId, tournamentType: "cancelled_fpr_protocol" },
  { projection: { _id: 0, "protocolCancellation.generation": 1 }, limit: 1, maxTimeMS: 5000 },
];
return [msg, null];
