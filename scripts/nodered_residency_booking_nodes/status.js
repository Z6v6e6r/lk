const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Correlation-Id",
  "Cache-Control": "no-store",
  "Content-Type": "application/json",
};
const finish = (status, payload) => {
  delete msg._residencyStatus;
  delete msg.url;
  delete msg.responseUrl;
  delete msg.method;
  delete msg.error;
  msg.statusCode = status;
  msg.headers = cors;
  msg.payload = payload;
  return [null, msg];
};
const unavailable = () => finish(503, { code: "RESIDENCY_STATUS_UNAVAILABLE" });
const readConfig = () => residencyTransportConfig(
  key => residencySetting(key, name => global.get(name), name => env.get(name)), "preview",
);

if (msg._residencyStatus) {
  const { clientSubscriptionId, url } = msg._residencyStatus;
  if (msg.error || msg.method !== "POST" || msg.url !== url || msg.responseUrl !== url) return unavailable();
  if (msg.statusCode === 401) return finish(401, { code: "AUTH_REQUIRED" });
  if (msg.statusCode !== 200) return unavailable();

  try {
    const checkedAt = Date.now();
    const proof = validateResidencyBookingContext(msg.payload, clientSubscriptionId, checkedAt);
    return finish(200, { clientSubscriptionId,
      activeFrom: proof.binding.activeFrom, activeTo: proof.binding.activeTo,
      checkedAt: new Date(checkedAt).toISOString(), validUntil: new Date(proof.validUntil).toISOString(),
    });
  } catch {
    return unavailable();
  }
}

if (msg.req?.method === "OPTIONS") return finish(204, "");
const auth = msg.req?.headers?.authorization;
if (typeof auth !== "string" || !/^Bearer \S+$/i.test(auth)) return finish(401, { code: "AUTH_REQUIRED" });
const body = msg.payload;
if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 1
  || typeof body.clientSubscriptionId !== "string"
  || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.clientSubscriptionId)) {
  return finish(400, { code: "INVALID_SUBSCRIPTION_ID" });
}

let config;
try { config = readConfig(); } catch { return unavailable(); }
if (!config) return unavailable();
msg._residencyStatus = { clientSubscriptionId: body.clientSubscriptionId, url: config.url };
msg.method = "POST";
msg.url = config.url;
msg.headers = { Authorization: auth, "X-Subscriptions-Integration-Token": config.token,
  "Content-Type": "application/json", Accept: "application/json" };
msg.payload = { clientSubscriptionId: body.clientSubscriptionId };
msg.requestTimeout = 10_000;
msg.followRedirects = false;
msg.maxRedirects = 0;
delete msg.responseUrl;
delete msg.statusCode;
return [msg, null];
