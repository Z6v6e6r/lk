const result = msg.payload;
const ok = !msg.error && result?.acknowledged === true &&
  (result.matchedCount === 1 || result.upsertedCount === 1);
msg.statusCode = ok ? 200 : 503;
msg.headers = ok ? {} : { 'Retry-After': '5' };
msg.payload = ok ? { ok: true } : { ok: false, code: 'ANALYTICS_UNAVAILABLE' };
delete msg.error;
return msg;
