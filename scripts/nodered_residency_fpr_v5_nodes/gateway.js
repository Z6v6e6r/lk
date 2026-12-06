const input = msg.payload;
const action = typeof input?.action === "string" ? input.action : "";
if (!action.startsWith("fpr-v5-")) return [msg, null];

const reply = (statusCode, payload) => [null, {
  req: msg.req, res: msg.res, statusCode, payload,
  headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*", "Referrer-Policy": "no-referrer" },
}];
const pending = () => reply(202, { state: "PENDING_CONFIRMATION", code: "FPR_ORIGINAL_STATE_UNVERIFIED" });
const resumePayment = action === "fpr-v5-resume-payment";
const startsPayment = action === "fpr-v5-start" || resumePayment;
const operations = ["fpr-v5-quote", "fpr-v5-start", "fpr-v5-status", "fpr-v5-resume-payment"];
const shape = ["action", "clientSubscriptionId", "exerciseId", "operationId"];
if (startsPayment) shape.push("quoteDigest");
if (resumePayment) shape.push("bookingId");
const id = value => typeof value === "string" && /^[A-Za-z0-9._:-]{1,200}$/.test(value);
const { exerciseId, clientSubscriptionId, operationId, quoteDigest, bookingId } = input;
if (msg.req?.method !== "POST" || !operations.includes(action)
  || Object.keys(input).sort().join(",") !== shape.sort().join(",")
  || ![exerciseId, clientSubscriptionId, operationId].every(id)
  || (startsPayment && !/^sha256:[a-f0-9]{64}$/.test(quoteDigest))
  || (resumePayment && !id(bookingId))) {
  return reply(400, { code: "FPR_OPERATION_INVALID" });
}
const bearer = msg.req.headers?.authorization;
if (typeof bearer !== "string" || !/^Bearer [A-Za-z0-9._~+\/-]+={0,2}$/i.test(bearer) || bearer.length > 12_000) {
  return reply(401, { code: "FPR_AUTH_REQUIRED" });
}
const writer = env.get("TOURNAMENT_OWNER_INTEGRATION_TOKEN");
const recoveryOnly = env.get("TOURNAMENT_OWNER_RECOVERY_ONLY") === "true";
const enabled = env.get("LK1_RESIDENCY_FPR_V5_ENABLED") === "true";
const operation = { operationId, clientSubscriptionId };
const requestDeadline = Date.now() + 28_000;
const digest = "sha256:45b229fb64e992ac116a8c06b625b274ea54998dc81412ade696fc23edc51c54";
let base;
try {
  const configured = new fprUrl.URL(env.get("TOURNAMENT_OWNER_API_BASE"));
  if (configured.protocol !== "https:" || configured.username || configured.password
    || configured.search || configured.hash || !configured.pathname.replace(/\/$/, "").endsWith("/api")
    || typeof writer !== "string" || !writer || /[\r\n]/.test(writer)) throw Error();
  base = configured.origin + configured.pathname.replace(/\/$/, "")
    + "/tournaments/" + encodeURIComponent(exerciseId) + "/residency-fpr-v5/";
} catch {
  return reply(503, { code: "FPR_GATEWAY_UNAVAILABLE" });
}

// Only this fixed CUP target receives the bearer and owner token. Node HTTPS has no redirect handling.
const call = (path, body) => new Promise((resolve, reject) => {
  const remaining = requestDeadline - Date.now();
  if (remaining <= 0) return reject(new Error("FPR_CUP_TIMEOUT"));
  const serialized = body && JSON.stringify(body);
  const headers = { Accept: "application/json", Authorization: bearer, "x-cup-integration-token": writer,
    "x-fpr-compatibility-digest": digest };
  if (serialized) headers["Content-Type"] = "application/json";
  const request = fprHttps.request(base + path, { method: serialized ? "POST" : "GET", headers }, response => {
    const chunks = [];
    let size = 0;
    response.on("data", chunk => {
      size += chunk.length;
      if (size > 64 * 1024) request.destroy(new Error("FPR_RESPONSE_LIMIT"));
      else chunks.push(chunk);
    });
    response.on("error", reject);
    response.on("end", () => {
      try { resolve({ status: response.statusCode, data: JSON.parse(Buffer.concat(chunks).toString("utf8")) }); }
      catch { reject(new Error("FPR_RESPONSE_INVALID")); }
    });
  });
  const timer = setTimeout(() => request.destroy(new Error("FPR_CUP_TIMEOUT")), Math.min(12_000, remaining));
  request.once("error", reject);
  request.once("close", () => clearTimeout(timer));
  request.end(serialized);
});
const readStatus = async (target = operation) => {
  const result = await call("status?" + new fprUrl.URLSearchParams(target).toString());
  return result.status === 200 ? result.data : undefined;
};
const statusReply = data => {
  if (data?.state === "COMPLETED" && id(data.bookingId) && id(data.transactionId)) {
    return reply(200, { state: "COMPLETED", bookingId: data.bookingId, transactionId: data.transactionId });
  }
  if (data?.state === "PAYMENT_PENDING" && id(data.bookingId) && id(data.transactionId)) {
    return reply(202, { state: "PAYMENT_PENDING", bookingId: data.bookingId, transactionId: data.transactionId,
      paymentUrl: data.paymentUrl, paymentExpiresAt: data.paymentExpiresAt, toPayMinor: data.toPayMinor });
  }
  if (data?.state === "BOOKING_ACKNOWLEDGED" && id(data.bookingId)) {
    return reply(202, { state: "BOOKING_ACKNOWLEDGED", bookingId: data.bookingId });
  }
  return pending();
};
const status = async () => statusReply(await readStatus());
const startPayment = async () => {
  await call("dispatch", { ...operation, quoteDigest, phase: "PAYMENT" });
  return status();
};
try {
  if (action === "fpr-v5-status" || (startsPayment && (!enabled || recoveryOnly))) return await status();
  if (!enabled || recoveryOnly) return reply(200, { state: "UNAVAILABLE" });
  if (resumePayment) {
    const stored = await readStatus();
    if (stored?.bookingId !== bookingId) return pending();
    return stored.state === "BOOKING_ACKNOWLEDGED" ? await startPayment() : statusReply(stored);
  }
  if (action === "fpr-v5-quote") {
    const quoted = await call("quote", operation);
    if ((quoted.status === 200 || quoted.status === 201) && quoted.data?.state === "QUOTED"
      && quoted.data.exerciseId === exerciseId && quoted.data.subscriptionId === clientSubscriptionId) {
      const { quoteDigest, actorClientId, tariffId, baseMinor, priceMinor, startsAt,
        durationMinutes, evaluatedAt, expiresAt } = quoted.data;
      return reply(200, { state: "QUOTED", quoteDigest, actorClientId, tariffId, exerciseId, clientSubscriptionId,
        baseMinor, priceMinor, startsAt, durationMinutes, evaluatedAt, expiresAt,
        ...(id(quoted.data.operationId) ? { operationId: quoted.data.operationId } : {}) });
    }
    if ([200, 201].includes(quoted.status) && quoted.data?.state === "ALREADY_STARTED") {
      const selected = id(quoted.data.operationId) ? { ...operation, operationId: quoted.data.operationId } : operation;
      return statusReply(await readStatus(selected));
    }
    if ([200, 201, 404, 409].includes(quoted.status)) return reply(200, { state: "UNAVAILABLE" });
    return reply(503, { code: "FPR_QUOTE_UNAVAILABLE" });
  }
  const admitted = await call("admit", { ...operation, quoteDigest });
  if (admitted.status === 409 && admitted.data?.code === "FPR_QUOTE_CHANGED") {
    return reply(409, { code: "FPR_QUOTE_CHANGED" });
  }
  if (![200, 201].includes(admitted.status) || admitted.data?.state !== "RESERVED") {
    const stored = await readStatus();
    if ([200, 201].includes(admitted.status) && admitted.data?.state === "PENDING_CONFIRMATION"
      && stored?.state === "BOOKING_ACKNOWLEDGED" && id(stored.bookingId)) {
      // The first request may have stopped after CUP stored its booking ACK.
      // CUP still owns the original-key payment claim and can win it once.
      return await startPayment();
    }
    return statusReply(stored);
  }
  if (admitted.data?.admission?.compatibilityDigest !== digest) return pending();
  const booked = await call("dispatch", { ...operation, quoteDigest, phase: "BOOKING" });
  if ([200, 201].includes(booked.status) && booked.data?.state === "BOOKING_ACKNOWLEDGED" && id(booked.data.bookingId)) {
    return await startPayment();
  }
  return await status();
} catch {
  // A transport failure may hide a provider effect. The client can re-read the original key.
  return action === "fpr-v5-quote" ? reply(503, { code: "FPR_QUOTE_UNAVAILABLE" }) : pending();
}
