#!/usr/bin/env node
/**
 * Publish a validated РАбуста policy snapshot into an ISOLATED ЦУП.
 *
 * The publisher never infers product data: it refuses an unvalidated snapshot, an
 * inferred/empty scope, a target that is not an isolated ЦУП, or a publication whose
 * read-back does not match. The production ЦУП adapter is still an external dependency;
 * this contract is rehearsed against `scripts/tests/support/isolatedCup.mjs`.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { validateRaBoostTerms } from '../validate_ra_boost_terms.mjs';

const PRODUCT_ID = 'aa5f492e-17d1-4f02-be28-16dad1660f84';
const TENANT = 'iSkq6G';
const AMOUNT_MINOR = 880000;
const DURATION_DAYS = 7;
const PUBLICATION_ID = /^[a-z0-9][a-z0-9-]{7,63}$/;
const ISOLATED_HOST = /^(?:127\.0\.0\.1|localhost|\[::1\]|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|(?:[a-z0-9-]+\.)+test)$/;

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
};
export const policyDigest = (policy) => 'sha256:' + sha256(JSON.stringify(canonical(
  Object.fromEntries(Object.entries(policy).filter(([key]) => key !== 'publicationDigest')),
)));

/** Only a loopback, private or .test origin may receive a policy publication. */
export function assertIsolatedCup(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('CUP_TARGET_INVALID'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('CUP_TARGET_INVALID');
  if (url.username || url.password || url.hash || url.search) throw new Error('CUP_TARGET_INVALID');
  if (!ISOLATED_HOST.test(url.hostname)) throw new Error('CUP_TARGET_NOT_ISOLATED');
  return url;
}

function assertSnapshot(terms, now) {
  const checked = validateRaBoostTerms(terms, now);
  if (!checked.ok) throw new Error('TERMS_REJECTED:' + checked.errors.join(','));
  const policy = checked.policy;
  if (policy.productId !== PRODUCT_ID || policy.tenantKey !== TENANT
    || policy.productAmountMinor !== AMOUNT_MINOR || policy.durationDays !== DURATION_DAYS)
    throw new Error('TERMS_NOT_THE_EXACT_PRODUCT');
  // No inferred coverage: the approved station/service scope file is mandatory.
  if (!Array.isArray(policy.scopes) || !policy.scopes.length) throw new Error('SCOPES_REQUIRED');
  if (policy.publicationDigest !== policyDigest(policy)) throw new Error('DIGEST_MISMATCH');
  return { policy, termsSha256: checked.termsSha256 };
}

async function request(base, path, { method = 'POST', token, body, idempotencyKey } = {}) {
  const headers = { 'content-type': 'application/json', 'x-correlation-id': crypto.randomUUID() };
  if (token) headers.authorization = 'Bearer ' + token;
  if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
  const response = await fetch(new URL(path, base), {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const text = await response.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
  return { statusCode: response.status, payload };
}

/**
 * Publish the exact snapshot. The ЦУП re-verifies the SKU mapping against the provider
 * evidence, the digest and the scope before it stores a version.
 */
export async function publishPolicy({
  cupUrl, token, terms, publicationId, now = Date.now(), fetchReadback = true,
}) {
  if (!PUBLICATION_ID.test(publicationId || '')) throw new Error('PUBLICATION_ID_INVALID');
  const base = assertIsolatedCup(cupUrl);
  const { policy, termsSha256 } = assertSnapshot(terms, now);
  const body = {
    contractVersion: 1,
    publicationId,
    // The ЦУП recomputes every digest from the snapshot it stores; it never trusts a claim.
    policy,
    tenantKey: policy.tenantKey,
    productId: policy.productId,
    productAmountMinor: policy.productAmountMinor,
    durationDays: policy.durationDays,
    saleMode: policy.saleMode,
    providerEvidence: {
      productId: policy.productId,
      factsSha256: sha256(JSON.stringify(canonical(policy.providerFacts))),
      providerFacts: policy.providerFacts,
    },
    scopes: policy.scopes,
    benefitRules: policy.benefitRules ?? null,
    publicationDigest: policy.publicationDigest,
    termsSha256,
    validUntilMs: policy.validUntilMs,
    state: 'ACTIVE',
  };
  const published = await request(base, 'cup/policies', { token, body, idempotencyKey: publicationId });
  if (published.statusCode !== 200 && published.statusCode !== 201) {
    throw new Error('CUP_REJECTED:' + (published.payload?.code || published.statusCode));
  }
  const result = published.payload;
  if (!result || result.publicationId !== publicationId) throw new Error('CUP_RECEIPT_INVALID');
  if (result.digest !== termsSha256) throw new Error('CUP_RECEIPT_DIGEST_MISMATCH');
  if (result.verifiedProductId !== policy.productId) throw new Error('CUP_RECEIPT_PRODUCT_MISMATCH');
  if (!Number.isSafeInteger(result.version) || result.version < 1) throw new Error('CUP_RECEIPT_VERSION_INVALID');

  if (fetchReadback) {
    const read = await request(base, 'cup/policies/' + publicationId, { method: 'GET', token });
    if (read.statusCode !== 200) throw new Error('CUP_READBACK_MISSING');
    if (read.payload?.digest !== termsSha256 || read.payload?.state !== result.state) {
      throw new Error('CUP_READBACK_MISMATCH');
    }
  }
  return {
    publicationId, version: result.version, digest: result.digest, termsSha256,
    state: result.state, verifiedProductId: result.verifiedProductId, publishedAt: result.publishedAt,
    cupOrigin: base.origin, saleMode: policy.saleMode,
  };
}

/** Suspend or restore a published policy. Suspension stops new sales without deleting evidence. */
export async function setPolicyState({ cupUrl, token, publicationId, state }) {
  if (!['ACTIVE', 'SUSPENDED'].includes(state)) throw new Error('POLICY_STATE_INVALID');
  const base = assertIsolatedCup(cupUrl);
  const result = await request(base, 'cup/policies/' + publicationId + '/state', {
    token, body: { contractVersion: 1, state, reason: state === 'SUSPENDED' ? 'NEW_SALES_STOP' : 'RESTORE' },
    idempotencyKey: publicationId + ':' + state.toLowerCase(),
  });
  if (result.statusCode !== 200) throw new Error('CUP_STATE_REJECTED:' + (result.payload?.code || result.statusCode));
  if (result.payload?.publicationId !== publicationId || result.payload?.state !== state) {
    throw new Error('CUP_STATE_READBACK_MISMATCH');
  }
  return result.payload;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...args] = process.argv.slice(2);
  const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
  const usage = () => {
    console.error('Usage: node scripts/ra_boost/publish_policy.mjs publish TERMS.json CUP_URL TOKEN PUBLICATION_ID');
    console.error('       node scripts/ra_boost/publish_policy.mjs state CUP_URL TOKEN PUBLICATION_ID ACTIVE|SUSPENDED');
    process.exitCode = 2;
  };
  const run = async () => {
    if (command === 'publish' && args.length === 4) {
      return publishPolicy({ terms: readJson(args[0]), cupUrl: args[1], token: args[2], publicationId: args[3] });
    }
    if (command === 'state' && args.length === 4) {
      return setPolicyState({ cupUrl: args[0], token: args[1], publicationId: args[2], state: args[3] });
    }
    return usage();
  };
  try {
    const result = await run();
    if (result) console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
