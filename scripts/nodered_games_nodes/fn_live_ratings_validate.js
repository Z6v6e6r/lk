// Legacy routes have no tenant-bound canonical reader. Never use another tenant's CUP.
msg.statusCode = 503;
msg.headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
msg.payload = { ok: false, error: "CANONICAL_LEVEL_UNAVAILABLE", items: [] };
return [null, msg, null];
