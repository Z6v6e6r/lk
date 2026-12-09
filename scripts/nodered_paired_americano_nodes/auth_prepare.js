const source = msg.payload;
const rows = Array.isArray(source) ? source : [source];
const params = msg.req?.body?.params;
const needsAuth = isCreate
  ? source?.tournamentType === 'paired_americano' && source.params?.pairedAmericanoMultipleCycles === true
  : rows.some(pairedCycleState) || params?.pairedAmericanoCycleCommand != null || params?.pairedAmericanoRevision != null;
if (!needsAuth) return [msg, null, null];

const token = String(msg.req?.headers?.authorization || '').trim();
if (!/^Bearer\s+\S+$/i.test(token)) {
  msg.statusCode = 401;
  msg.payload = { error: 'AUTH_TOKEN_REQUIRED', message: 'Необходимо войти в личный кабинет' };
  return [null, null, msg];
}
msg._pairedAmericanoAuth = { isCreate, source, headers: msg.headers };
msg.method = 'GET';
msg.url = 'https://api.vivacrm.ru/end-user/api/v1/iSkq6G/profile';
msg.requestTimeout = 5000;
msg.headers = { Authorization: token, Accept: 'application/json' };
msg.payload = undefined;
return [null, msg, null];
