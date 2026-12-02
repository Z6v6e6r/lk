const respond = (statusCode, error, message) => {
  msg.statusCode = statusCode;
  msg.payload = { error, message };
  return [null, msg];
};
const { tournamentId, generation } = msg.payload || {};
if (typeof tournamentId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(tournamentId)
    || typeof generation !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z:[a-f0-9]{16}$/i.test(generation)) {
  return respond(400, "FPR_CANCEL_INVALID", "Откройте актуальный протокол турнира.");
}
const token = msg.req?.headers?.authorization;
if (typeof token !== "string" || !/^Bearer\s+\S+$/i.test(token)) {
  return respond(401, "AUTH_TOKEN_REQUIRED", "Войдите в личный кабинет.");
}
msg._fprCancellation = { tournamentId, generation };
msg.method = "GET";
msg.url = "https://api.vivacrm.ru/end-user/api/v1/iSkq6G/profile";
msg.headers = { Authorization: token, Accept: "application/json" };
msg.payload = undefined;
return [msg, null];
