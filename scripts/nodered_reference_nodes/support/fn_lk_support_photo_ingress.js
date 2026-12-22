const respond = (statusCode, payload) => [null, {
  req: msg.req, res: msg.res, _msgid: msg._msgid, statusCode,
  headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" },
  payload,
}];
const fail = (statusCode, code) => respond(statusCode, { ok: false, code });
const object = (value) => value && typeof value === "object" && !Array.isArray(value);
const phone = (value) => {
  const digits = typeof value === "string" ? value.replace(/\D/g, "") : "";
  if (digits.length === 10) return "7" + digits;
  return /^8\d{10}$/.test(digits) ? "7" + digits.slice(1) : digits;
};

const pending = msg._lkSupportPhoto;
if (msg.error) return fail(503, "SUPPORT_PHOTO_UNAVAILABLE");
if (pending?.step === "ingest") {
  const status = Number(msg.statusCode);
  if (!(status >= 200 && status < 300)) {
    return status === 429 ? fail(429, "SUPPORT_PHOTO_BUSY") : fail(503, "SUPPORT_PHOTO_UNCONFIRMED");
  }
  const dialogId = msg.payload?.dialog?.id;
  const message = msg.payload?.message;
  if (typeof dialogId !== "string" || typeof message?.id !== "string" || message.dialogId !== dialogId) {
    return fail(503, "SUPPORT_PHOTO_UNCONFIRMED");
  }
  return respond(201, { ok: true, message: {
    id: message.id, dialogId, stationId: pending.stationId,
  } });
}

if (pending?.step === "station") {
  if (msg.statusCode !== 200 || !Array.isArray(msg.payload?.stations)) {
    return fail(503, "SUPPORT_PHOTO_UNAVAILABLE");
  }
  const stations = msg.payload.stations.filter((row) => row?.id === pending.stationId);
  if (stations.length !== 1 || typeof stations[0].name !== "string" || !stations[0].name.trim()) {
    return fail(400, "SUPPORT_PHOTO_STATION_INVALID");
  }
  const integration = env.get("SUPPORT_INTEGRATION_TOKEN");
  const media = env.get("SUPPORT_MEDIA_INTEGRATION_TOKEN") || integration;
  if (!media) return fail(503, "SUPPORT_PHOTO_UNAVAILABLE");
  const { actor, text, attachments, stationId } = pending;
  msg._lkSupportPhoto = { step: "ingest", stationId };
  msg.method = "POST";
  msg.url = "http://127.0.0.1:3000/api/support/dialogs/events";
  msg.requestTimeout = 45000;
  msg.followRedirects = false;
  msg.headers = {
    "Content-Type": "application/json", Accept: "application/json",
    "x-support-media-token": media,
    ...(integration ? { "x-integration-token": integration } : {}),
  };
  msg.payload = {
    connector: "WEB_LK", externalUserId: actor.id, externalChatId: "lk:" + actor.id,
    displayName: actor.name, phone: actor.phone, text, kind: "MEDIA", attachments,
    stationId, selectedStationId: stationId, stationName: stations[0].name,
    meta: { channel: "WEB", direction: "INBOUND", authorType: "CLIENT", eventType: "MESSAGE",
      source: "lk_support_widget", surface: "cabinet", lkVerifiedPhoto: true },
  };
  return [msg, null];
}

const actor = msg._verifiedCommunityActor;
if (msg._communityPolicyAuthFailure === "UNAVAILABLE") return fail(503, "SUPPORT_PHOTO_AUTH_UNAVAILABLE");
if (msg._communityPolicyAuthFailure || !actor) return fail(401, "SUPPORT_PHOTO_AUTH_REQUIRED");
const actorPhone = phone(actor.phone);
if (typeof actor.id !== "string" || !/^[a-z0-9_-]{1,120}$/i.test(actor.id) || !/^\d{10,15}$/.test(actorPhone)) {
  return fail(403, "SUPPORT_PHOTO_ACTOR_INVALID");
}

const body = msg.payload;
if (!object(body) || Object.keys(body).some((key) => !["stationId", "text", "attachments", "expectedClientId"].includes(key))
  || typeof body.stationId !== "string" || !/^[a-z0-9_-]{1,120}$/i.test(body.stationId)
  || typeof body.text !== "string" || body.text.length > 4000
  || !Array.isArray(body.attachments) || !body.attachments.length || body.attachments.length > 10) {
  return fail(400, "SUPPORT_PHOTO_INPUT_INVALID");
}
if (body.expectedClientId !== actor.id) return fail(403, "SUPPORT_PHOTO_ACTOR_MISMATCH");
let encoded = 0;
const attachments = [];
const seen = new Set();
for (const item of body.attachments) {
  if (!object(item) || item.type !== "IMAGE" || typeof item.id !== "string" || !/^[a-z0-9_-]{1,120}$/i.test(item.id)
    || seen.has(item.id) || typeof item.url !== "string" || item.url.length > 1400000
    || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(item.url) || item.mediaRef || item.mediaScope) {
    return fail(400, "SUPPORT_PHOTO_INPUT_INVALID");
  }
  seen.add(item.id);
  encoded += item.url.length;
  if (encoded > 2800000) return fail(413, "SUPPORT_PHOTO_TOO_LARGE");
  attachments.push({ id: item.id, type: "IMAGE", url: item.url, mimeType: "image/jpeg",
    name: typeof item.name === "string" ? item.name.slice(0, 240) : "Фото" });
}
msg._lkSupportPhoto = { step: "station", stationId: body.stationId, text: body.text.trim(), attachments,
  actor: { id: actor.id, phone: actorPhone, name: typeof actor.name === "string" ? actor.name.slice(0, 200) : "Клиент" } };
msg.method = "GET";
msg.url = "http://127.0.0.1:1880/lk/onboarding/stations";
msg.requestTimeout = 4000;
msg.followRedirects = false;
msg.headers = { Accept: "application/json" };
msg.payload = undefined;
return [msg, null];
