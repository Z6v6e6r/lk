const tournamentId = msg._fprCancellation?.tournamentId;
if (!tournamentId || msg.error || msg.payload?.acknowledged !== true) {
  msg.statusCode = 503;
  msg.payload = { error: "FPR_CANCEL_UNCONFIRMED", message: "Сервер не подтвердил отмену. Обновите протокол." };
} else if (msg.payload.modifiedCount !== 1) {
  msg.statusCode = 409;
  msg.payload = { error: "FPR_CANCEL_CONFLICT", message: "Протокол изменился, уже начат или недоступен для отмены. Обновите турнир." };
} else {
  const cache = flow.get("lkTournamentHistoryResponseCache") || {};
  delete cache["id:" + tournamentId];
  flow.set("lkTournamentHistoryResponseCache", cache);
  msg.statusCode = 200;
  msg.payload = { ok: true, tournamentId };
}
delete msg.error;
return msg;
