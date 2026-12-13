import { createHash, randomUUID } from "node:crypto";
import { ResidencyLifecycleError } from "./residency-lifecycle.mjs";
import { matchesGroupQuoteTarget } from "./residency-lifecycle-provider.mjs";

export const GROUP_QUOTE_COLLECTION = "lk_residency_group_quotes";
export const GROUP_QUOTE_TTL_INDEX = "residency_group_quote_expiry";
const READ = { readConcern: { level: "majority" }, maxTimeMS: 2000 };
const WRITE = { writeConcern: { w: "majority", j: true, wtimeoutMS: 5000 } };
const KIND = "GROUP_TRAINING_SUBSCRIPTION_DISCOUNT_V1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const uuid = value => typeof value === "string" && UUID.test(value);
const digest = value => createHash("sha256").update(JSON.stringify(value, function sort(_key, item) {
  return item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item;
})).digest("hex");
const same = (left, right) => digest(left) === digest(right);
const terms = quote => Object.fromEntries(Object.entries(quote).filter(([key]) => key !== "evaluatedAt" && key !== "expiresAt"));
const iso = value => new Date(value).toISOString();
const instant = value => typeof value === "string" && Number.isFinite(Date.parse(value))
  && iso(Date.parse(value)) === value ? Date.parse(value) : NaN;
const conflict = () => { throw new ResidencyLifecycleError(409, "RESIDENCY_GROUP_QUOTE_UNCONFIRMED", "The group quote is unavailable or changed"); };
const missing = () => { throw new ResidencyLifecycleError(404, "RESIDENCY_GROUP_QUOTE_NOT_FOUND", "Group quote not found"); };

export function groupQuoteSelector(body) {
  if (!body || !Object.hasOwn(body, "residencyOrderId")) return null;
  if (!uuid(body.residencyOrderId) || Object.keys(body).some(key => !["residencyOrderId", "quoteId"].includes(key))
    || (Object.hasOwn(body, "quoteId") && !uuid(body.quoteId))) {
    throw new ResidencyLifecycleError(400, "RESIDENCY_GROUP_QUOTE_REQUEST_INVALID", "Invalid group quote request");
  }
  return { orderId: body.residencyOrderId.toLowerCase(), quoteId: body.quoteId?.toLowerCase() ?? null };
}

function priceEvaluation(authority, ctx, now) {
  const { scope, evidence, rightUntil, cutoffAt, activationObservedAt } = authority;
  const c = evidence.context;
  const e = c?.evidence;
  const tariff = ctx?.residencyGroupTariff;
  const row = ctx?.quotes?.[0];
  if (!ctx?.done || ctx.error || ctx.statusCode !== 200 || ctx.quotes?.length !== 1
    || !row || row.status !== "AVAILABLE" || row.kind !== KIND || row.discountPercent !== 50
    || !matchesGroupQuoteTarget(ctx.exercise, scope.target, now)
    || row.subscriptionId !== scope.clientSubscriptionId || row.actorClientId !== scope.providerClientId
    || row.exerciseId !== scope.target.exerciseId || Date.parse(row.startsAt) !== instant(scope.target.startsAt)
    || row.durationMinutes !== scope.target.durationMinutes || !uuid(row.productId) || !tariff
    || tariff.productId !== row.productId || tariff.basePriceMinor !== row.basePriceMinor
    || !Number.isSafeInteger(row.basePriceMinor) || row.basePriceMinor <= 0 || row.basePriceMinor > 1_000_000
    || row.amountMinor !== row.basePriceMinor - Math.floor(row.basePriceMinor / 2)
    || row.freeMinutes !== 0 || !Number.isSafeInteger(row.evaluatedAt) || !Number.isSafeInteger(row.expiresAt)
    || !(instant(activationObservedAt) <= row.evaluatedAt && row.evaluatedAt <= now)
    || c?.clientSubscriptionId !== scope.clientSubscriptionId || c?.instance?.state !== "ACTIVE"
    || !e || !Number.isSafeInteger(e.mappingRevision) || !Number.isSafeInteger(e.instanceRevision)) conflict();
  const cupValidUntil = instant(evidence.validUntil);
  const expiresAt = Math.min(row.evaluatedAt + 30_000, row.expiresAt, cupValidUntil, instant(rightUntil), instant(cutoffAt));
  if (!(expiresAt > now)) conflict();
  const quote = {
    kind: KIND, productId: row.productId, basePriceMinor: row.basePriceMinor, amountMinor: row.amountMinor,
    currency: "RUB", discountPercent: 50, policyDigest: c.policyDigest,
    evaluatedAt: iso(row.evaluatedAt), expiresAt: iso(expiresAt),
  };
  const sources = {
    tariff: { ...tariff, source: "VIVA_GROUP_ONE_TIME" },
    policySource: "CUP_RESIDENCY_BOOKING_CONTEXT", policyDigest: c.policyDigest, policyVersion: c.policy?.policyVersion,
    mappingId: e.mappingId, mappingRevision: e.mappingRevision, publicationId: e.publicationId,
    subscriptionInstanceId: c.subscriptionInstanceId, instanceRevision: e.instanceRevision,
    activeFrom: c.instance.activeFrom, activeTo: c.instance.activeTo,
  };
  return { quote, sources, revision: digest(sources), cupValidUntil: iso(cupValidUntil), cutoffAt };
}

export function createResidencyGroupQuoteStore({ collection, now = Date.now }) {
  async function readForScope(authority, quoteId) {
    const key = digest(authority.scope);
    const row = await collection.findOne({ _id: key, quoteId }, READ);
    if (!row || !same(row.scope ?? null, authority.scope)) missing();
    if (row.orderRevision !== authority.orderRevision || !(row.expiresAt instanceof Date && row.expiresAt.getTime() > now())) conflict();
    if (!row.quote || !row.sources || digest(row.sources) !== row.revision
      || row.quoteSha256 !== digest({ scope: authority.scope, quote: row.quote })
      || instant(row.quote.expiresAt) !== row.expiresAt.getTime()) conflict();
    return row;
  }

  async function complete(authority, ctx, quoteId) {
    const checkedAt = now();
    const current = priceEvaluation(authority, ctx, checkedAt);
    let row;
    if (quoteId) {
      row = await readForScope(authority, quoteId);
      if (row.revision !== current.revision || !same(terms(row.quote), terms(current.quote))
        || instant(row.quote.expiresAt) > instant(current.quote.expiresAt)) conflict();
    } else {
      const { scope, orderRevision } = authority;
      const { quote, revision, sources } = current;
      row = { _id: digest(scope), quoteId: randomUUID(), scope, orderRevision, quote, revision, sources,
        quoteSha256: digest({ scope, quote }), expiresAt: new Date(quote.expiresAt) };
      let result;
      try {
        result = await collection.replaceOne({ _id: row._id, "quote.evaluatedAt": { $lt: quote.evaluatedAt } },
          row, { ...WRITE, upsert: true });
      } catch (error) {
        if (error?.code === 11000) conflict();
        throw error;
      }
      if (result?.acknowledged !== true || result.modifiedCount + result.upsertedCount !== 1) conflict();
      await readForScope(authority, row.quoteId);
    }
    if (row.expiresAt.getTime() <= now()) conflict();
    return { scope: authority.scope, quoteId: row.quoteId, quote: row.quote, quoteSha256: row.quoteSha256,
      revision: row.revision, sources: row.sources, cupValidUntil: current.cupValidUntil, cutoffAt: current.cutoffAt };
  }

  // The initial point read checks the locator. Only complete returns revalidated proof.
  return { complete, readForScope };
}
