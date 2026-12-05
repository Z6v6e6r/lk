if (ctx?.command === "CONFIRM_LEGACY_PERSONAL_INVITATION") {
  const validUuid = (value) => typeof value === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
  if (statusCode !== 200 || payload?.legacyGameId !== ctx.gameId
    || payload.recipientClientId !== ctx.recipientClientId
    || !validUuid(payload.canonicalGameId) || !validUuid(payload.invitationId)) {
    return respond(503, "LEGACY_GAME_BRIDGE_RESPONSE_INVALID", "Канонический сервис вернул некорректный ответ");
  }
  msg.headers = { "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" };
  msg.payload = { legacyGameId: ctx.gameId, canonicalGameId: payload.canonicalGameId,
    recipientClientId: ctx.recipientClientId, invitationId: payload.invitationId };
  return [null, msg];
}
