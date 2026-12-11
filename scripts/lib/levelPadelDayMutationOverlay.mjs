import { combinedParents } from "../compose_level_training_signed_owner.mjs";
import { createHash } from "node:crypto";

const originalGraphSha256 = "fa51dd763582f3fb81b4844f87cb2c6a6259ff9ee16d30c2f1926e7b587f7ae8";
const mutationIds = ["in", "prepare", "adapt", "mongo", "response", "http_response"]
  .map(suffix => "pd5245_mutation_" + suffix);

const prepare = `
const body = msg.payload;
msg._padelDayOriginal = {
  authorization: msg.req?.headers?.authorization,
  action: msg.req?.params?.action,
  guardId: msg.req?.params?.guardId,
  idempotencyKey: body && typeof body === "object" && !Array.isArray(body) ? body.idempotencyKey : undefined,
};
delete msg.payload;
delete msg.headers;
delete msg.query;
return [msg, null];`.trim();

const adapt = `
const input = msg._padelDayOriginal;
if (typeof input.authorization !== "string" || !/^Bearer [^\\s,]+$/i.test(input.authorization)) {
  delete msg._padelDayOriginal;
  msg._padelDayResult = { statusCode: 401, body: { ok: false, code: "PADEL_DAY_ORIGINAL_AUTH_REQUIRED" } };
}
return msg;`.trim();

const execute = `
const input = msg._padelDayOriginal;
delete msg._padelDayOriginal;
if (msg._padelDayResult?.statusCode === 401) return msg;
try {
  const mutate = global.get("padelDayOriginalMutationV1");
  if (typeof mutate === "function" && input) {
    msg._padelDayResult = await mutate(input);
    return msg;
  }
} catch {
  // A transport failure can follow a committed update. The original owner reconciles it.
}
msg._padelDayResult = { statusCode: 503, body: { ok: false, code: "PADEL_DAY_ORIGINAL_COMMIT_UNKNOWN" } };
return msg;`.trim();

const response = `
const result = msg._padelDayResult;
delete msg._padelDayResult;
const status = result?.body?.status;
const allowedErrors = {
  400: "PADEL_DAY_ORIGINAL_INVALID",
  401: "PADEL_DAY_ORIGINAL_AUTH_REQUIRED",
  403: "PADEL_DAY_ORIGINAL_UNBOUND",
  409: "PADEL_DAY_ORIGINAL_HOLD",
  503: "PADEL_DAY_ORIGINAL_COMMIT_UNKNOWN",
};
msg.headers = {
  "content-type": "application/json; charset=utf-8",
  "access-control-allow-origin": "*",
  "cache-control": "no-store",
};
if (result?.statusCode === 200 && result.body.ok === true && ["PAYMENT_PENDING", "RELEASED"].includes(status)) {
  msg.statusCode = 200;
  msg.payload = { ok: true, status };
} else {
  msg.statusCode = Object.hasOwn(allowedErrors, result?.statusCode)
    && allowedErrors[result.statusCode] === result?.body?.code && result?.body?.ok === false
    ? result.statusCode : 503;
  msg.payload = { ok: false, code: allowedErrors[msg.statusCode] };
}
return msg;`.trim();

export function composePadelDayMutationOverlay(bytes) {
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (![originalGraphSha256, ...Object.values(combinedParents)].includes(digest)) throw new Error("Unreviewed PadelDay graph");
  const source = JSON.parse(bytes);
  const byId = new Map(source.map(node => [node.id, node]));
  if (byId.size !== source.length || mutationIds.some(id => !byId.has(id))) {
    throw new Error("Missing or repeated PadelDay node");
  }

  const [httpIn, request, auth, mongo, reply, httpOut] = mutationIds.map(id => byId.get(id));
  const storage = {
    id: mongo.id, type: "function", z: mongo.z, name: "Original-only PadelDay CAS",
    func: execute, outputs: 1, timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [],
    x: mongo.x, y: mongo.y, wires: mongo.wires,
  };
  const mutation = new Map([
    [httpIn.id, httpIn],
    [request.id, { ...request, func: prepare }],
    [auth.id, { ...auth, name: "Require PadelDay authorization input", func: adapt }],
    [storage.id, storage],
    [reply.id, { ...reply, func: response }],
    [httpOut.id, httpOut],
  ]);
  return { graph: source.map(node => mutation.get(node.id) ?? node), mutationIds };
}
