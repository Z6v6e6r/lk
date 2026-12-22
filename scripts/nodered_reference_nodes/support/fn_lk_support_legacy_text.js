if (!Array.isArray(msg.payload?.attachments) || !msg.payload.attachments.length) return [msg, null];
return [null, { req: msg.req, res: msg.res, _msgid: msg._msgid, statusCode: 403,
  headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" },
  payload: { ok: false, code: "SUPPORT_PHOTO_AUTH_REQUIRED" } }];
