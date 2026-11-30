/**
 * Minimal ISOLATED ЦУП stand for the РАбуста policy publication rehearsal.
 *
 * It is not the production ЦУП. It implements the publication contract the production
 * adapter must provide: an allowlisted VERIFIED SKU mapping, digest recomputation,
 * versioning, idempotent republication, suspend/restore and read-back. In-memory state
 * only; nothing is persisted and nothing leaves the process.
 */
import crypto from 'node:crypto';
import http from 'node:http';

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
};
const digestOf = (policy) => 'sha256:' + sha256(JSON.stringify(canonical(
  Object.fromEntries(Object.entries(policy || {}).filter(([key]) => key !== 'publicationDigest')),
)));

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

const APPROVED_BENEFITS = Object.freeze({
  maxActiveBookings: 8,
  freeGameMinutesPerDay: 60,
  gameOverageDiscountPercent: 30,
  groupTrainingDiscountPercent: 50,
  tournamentDiscountPercent: 50,
  proDiscountPercent: 50,
  proFreeVisit: false,
  freeFirstGroupOrTournamentPerDay: true,
});

export async function startIsolatedCup({
  verifiedProducts = [], token = 'cup-synthetic-token', now = () => Date.now(),
  approvedBenefits = APPROVED_BENEFITS,
} = {}) {
  const policies = new Map();
  const verified = new Set(verifiedProducts);
  const rejected = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
      const send = (statusCode, payload) => {
        res.writeHead(statusCode, { 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
      };
      const deny = (statusCode, code) => { rejected.push(code); send(statusCode, { code }); };
      if ((req.headers.authorization || '') !== 'Bearer ' + token) return deny(401, 'CUP_AUTH_REQUIRED');

      const state = url.pathname.match(/^\/cup\/policies\/([a-z0-9-]+)\/state$/);
      if (state && req.method === 'POST') {
        const policy = policies.get(state[1]);
        if (!policy) return deny(404, 'CUP_POLICY_NOT_FOUND');
        if (!['ACTIVE', 'SUSPENDED'].includes(body?.state)) return deny(400, 'CUP_STATE_INVALID');
        policy.state = body.state;
        policy.updatedAt = new Date(now()).toISOString();
        return send(200, {
          publicationId: policy.publicationId, version: policy.version,
          digest: policy.termsSha256, state: policy.state,
        });
      }
      const read = url.pathname.match(/^\/cup\/policies\/([a-z0-9-]+)$/);
      if (read && req.method === 'GET') {
        const policy = policies.get(read[1]);
        if (!policy) return deny(404, 'CUP_POLICY_NOT_FOUND');
        return send(200, {
          publicationId: policy.publicationId, version: policy.version, digest: policy.termsSha256,
          state: policy.state, verifiedProductId: policy.verifiedProductId, publishedAt: policy.publishedAt,
        });
      }
      if (url.pathname === '/cup/policies' && req.method === 'POST') {
        const policy = body?.policy;
        if (!policy || typeof policy !== 'object' || Array.isArray(policy)) return deny(400, 'CUP_POLICY_INVALID');
        if (body.contractVersion !== 1) return deny(400, 'CUP_CONTRACT_INVALID');
        // The ЦУП owns the VERIFIED mapping: an unknown or unverified SKU is refused.
        if (!verified.has(policy.productId)) return deny(409, 'CUP_PRODUCT_NOT_VERIFIED');
        if (body.providerEvidence?.productId !== policy.productId) return deny(409, 'CUP_PROVIDER_ID_MISMATCH');
        if (body.providerEvidence?.factsSha256 !== sha256(JSON.stringify(canonical(policy.providerFacts)))) {
          return deny(409, 'CUP_PROVIDER_EVIDENCE_MISMATCH');
        }
        // Every digest is recomputed from the stored snapshot.
        if (policy.publicationDigest !== digestOf(policy)) return deny(409, 'CUP_POLICY_DIGEST_MISMATCH');
        if (body.termsSha256 !== sha256(JSON.stringify(canonical(policy)))) return deny(409, 'CUP_TERMS_DIGEST_MISMATCH');
        // The ЦУП owns the approved benefit matrix: a snapshot that grants different
        // rights is refused instead of being published.
        if (!policy.benefitRules || typeof policy.benefitRules !== 'object'
          || Object.entries(approvedBenefits).some(([key, value]) => policy.benefitRules[key] !== value)
          || Object.keys(policy.benefitRules).length !== Object.keys(approvedBenefits).length) {
          return deny(409, 'CUP_BENEFIT_RULES_MISMATCH');
        }
        if (!Array.isArray(policy.scopes) || !policy.scopes.length) return deny(409, 'CUP_SCOPES_REQUIRED');
        if (policy.scopes.some((scope) => !scope || !UUID.test(scope.stationId))) return deny(409, 'CUP_SCOPE_INVALID');
        if (!Number.isSafeInteger(policy.validUntilMs) || policy.validUntilMs <= now()) return deny(409, 'CUP_VALIDITY_EXPIRED');
        if (policy.tenantKey !== 'iSkq6G') return deny(409, 'CUP_TENANT_MISMATCH');

        const existing = policies.get(body.publicationId);
        if (existing && existing.termsSha256 === body.termsSha256) {
          return send(200, {
            publicationId: existing.publicationId, version: existing.version, digest: existing.termsSha256,
            state: existing.state, verifiedProductId: existing.verifiedProductId,
            publishedAt: existing.publishedAt, unchanged: true,
          });
        }
        const version = existing ? existing.version + 1 : 1;
        const record = {
          publicationId: body.publicationId, version, policy, termsSha256: body.termsSha256,
          state: 'ACTIVE', verifiedProductId: policy.productId,
          publishedAt: new Date(now()).toISOString(), updatedAt: new Date(now()).toISOString(),
        };
        policies.set(body.publicationId, record);
        return send(201, {
          publicationId: record.publicationId, version, digest: record.termsSha256,
          state: record.state, verifiedProductId: record.verifiedProductId, publishedAt: record.publishedAt,
        });
      }
      return deny(404, 'CUP_ROUTE_NOT_FOUND');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    token,
    policies,
    rejected,
    get: (id) => policies.get(id),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
