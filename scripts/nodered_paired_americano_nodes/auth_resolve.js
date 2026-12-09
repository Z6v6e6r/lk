const pending = msg._pairedAmericanoAuth;
const status = Number(msg.statusCode);
const reject = (statusCode, error, message) => {
  msg.statusCode = statusCode;
  msg.payload = { error, message };
  return [null, null, msg];
};
// Reuse the host role verification used by the tournament broadcast.
msg._tournamentBroadcast = { tournamentId: 'paired-americano' };
const [authorized] = msg.error ? [] : (() => { PAIRED_AMERICANO_PROFILE_AUTH })();
delete msg.error;
const actor = authorized?._tournamentBroadcast;
delete msg._tournamentBroadcast;
delete msg._pairedAmericanoAuth;
delete msg.method;
delete msg.url;
delete msg.requestTimeout;
msg.headers = pending?.headers;
if (!pending || !actor?.profileId) return status === 401 || status === 403
  ? reject(401, 'AUTH_TOKEN_INVALID', 'Сессия истекла. Войдите снова')
  : reject(503, 'AUTH_SERVICE_UNAVAILABLE', 'Не удалось проверить доступ к турниру');
const record = Array.isArray(pending.source) ? pending.source[0] : pending.source;
const isOwner = String(record?.organizer?.id ?? '') === actor.profileId;
if (pending.isCreate ? !actor.hasHostingAccess : !actor.hasHostingAccess && !isOwner) {
  return reject(403, 'PAIRED_AMERICANO_FORBIDDEN', 'У вас нет доступа к управлению турниром');
}
msg._pairedAmericanoActor = actor.profileId;
msg.payload = pending.source;
if (pending.isCreate) {
  msg.payload.organizer = { ...msg.payload.organizer, id: actor.profileId };
  if (msg.payload.params.manualTournament === true) msg.payload.params.organizerId = actor.profileId;
}
return pending.isCreate ? [msg, null, null] : [null, msg, null];
