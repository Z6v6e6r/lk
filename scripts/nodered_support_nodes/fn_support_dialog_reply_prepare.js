const isObj = (value) => value && typeof value === "object" && !Array.isArray(value);
const toStr = (value) => {
  if (value === null || value === undefined) return null;
  const normalized = String(value).trim();
  return normalized ? normalized : null;
};

const dialogId = toStr(msg.req?.params?.dialogId);
// LK2 uses a dedicated authenticated CUP history and reply path.
if (dialogId?.startsWith("lk2-")) {
  msg.statusCode = 404;
  msg.headers = { "Content-Type": "application/json; charset=utf-8" };
  msg.payload = { error: "Dialog not found" };
  return [null, msg, null];
}
if (!dialogId) {
  msg.statusCode = 400;
  msg.headers = { "Content-Type": "application/json; charset=utf-8" };
  msg.payload = { error: "dialogId is required" };
  return [null, msg, msg];
}

const body = isObj(msg.payload) ? msg.payload : {};
const text = toStr(body.text || body.message || body.content);
if (!text) {
  msg.statusCode = 400;
  msg.headers = { "Content-Type": "application/json; charset=utf-8" };
  msg.payload = { error: "text is required" };
  return [null, msg, msg];
}

msg._supportReply = {
  dialogId,
  text,
  adminUserId: toStr(body.adminUserId || body.userId),
  adminName: toStr(body.adminName || body.authorName) || "Администратор",
  channel: toStr(body.channel)?.toUpperCase() || null,
  metadata: isObj(body.metadata) ? body.metadata : {},
};

msg.payload = {
  id: dialogId,
  archived: { $ne: true },
  dialogScope: { $ne: "STATION" },
};
return [msg, null, msg];
