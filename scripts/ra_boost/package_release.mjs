#!/usr/bin/env node
/**
 * Assemble and verify the РАбуста release package.
 *
 * The package is a set of exact artifacts plus one manifest: Node-RED graph and its
 * rollback preimage, the validated terms snapshot, the isolated ЦУП publication receipt,
 * the nginx candidate, the storefront release manifest/bundles, the launcher and
 * cancellation-worker bindings, and the install/rollback order. Every hash is recomputed
 * on verify; a missing or drifted artifact fails the package instead of being ignored.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { validateRaBoostTerms } from '../validate_ra_boost_terms.mjs';
import { readFinalGraph } from './finalize_graph.mjs';

const PRODUCT_ID = 'aa5f492e-17d1-4f02-be28-16dad1660f84';
const PRODUCT_AMOUNT_MINOR = 880000;
const DURATION_DAYS = 7;
const SHA256 = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/;
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const readIf = (file) => (file && fs.existsSync(file) ? fs.readFileSync(file) : null);

const ROLES = Object.freeze({
  'graph.flow.json': 'nodered-graph',
  'previous.flow.json': 'nodered-rollback-graph',
  'gateway.js': 'cancellation-gateway',
  'previous-gateway.js': 'cancellation-rollback-gateway',
  'terms.json': 'policy-terms',
  'cup-receipt.json': 'cup-publication-receipt',
  'parity-receipt.json': 'graph-parity-receipt',
  'lk.conf': 'nginx-candidate',
  'lk-guard.conf': 'nginx-guard',
});

const INSTALL_ORDER = Object.freeze([
  'nodered-graph', 'cancellation-gateway', 'policy-terms', 'cup-publication-receipt',
  'nginx-candidate', 'storefront-manifest', 'storefront-bundle',
]);

const ROLLBACK_ORDER = Object.freeze([
  'close-new-orders', 'nodered-rollback-graph', 'cancellation-rollback-gateway',
  'restore-storefront', 'restore-nginx', 'keep-checkout-store',
]);

function require_(value, code) {
  if (!value) throw new Error(code);
  return value;
}

function collectArtifacts(root) {
  const artifacts = [];
  for (const [file, role] of Object.entries(ROLES)) {
    const bytes = readIf(path.join(root, file));
    if (!bytes) continue;
    artifacts.push({ path: file, role, sha256: sha256(bytes), bytes: bytes.length });
  }
  const storefront = path.join(root, 'storefront');
  if (fs.existsSync(storefront)) {
    for (const entry of fs.readdirSync(storefront, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const relative = path.join('storefront', entry.name);
      const bytes = fs.readFileSync(path.join(root, relative));
      artifacts.push({
        path: relative, role: entry.name === 'release.json' ? 'storefront-manifest' : 'storefront-bundle',
        sha256: sha256(bytes), bytes: bytes.length,
      });
    }
  }
  return artifacts;
}

function checkTerms(terms, now) {
  const checked = require_(validateRaBoostTerms(terms, now), 'TERMS_MISSING');
  require_(checked.ok, 'TERMS_REJECTED:' + checked.errors.join(','));
  require_(terms.productId === PRODUCT_ID && terms.productAmountMinor === PRODUCT_AMOUNT_MINOR
    && terms.durationDays === DURATION_DAYS, 'TERMS_NOT_THE_EXACT_PRODUCT');
  require_(Array.isArray(terms.scopes) && terms.scopes.length > 0, 'TERMS_SCOPES_REQUIRED');
  return checked;
}

function checkStorefront(storefrontRoot) {
  const releasePath = path.join(storefrontRoot, 'release.json');
  const release = require_(readIf(releasePath), 'STOREFRONT_MANIFEST_MISSING');
  let manifest;
  try { manifest = JSON.parse(release.toString('utf8')); } catch { throw new Error('STOREFRONT_MANIFEST_NOT_JSON'); }
  require_(COMMIT.test(manifest.sourceCommit || ''), 'STOREFRONT_SOURCE_COMMIT_INVALID');
  require_(typeof manifest.version === 'string' && manifest.version.length > 8, 'STOREFRONT_VERSION_INVALID');
  require_(!String(manifest.version).includes('latest') && !String(manifest.sourceCommit).includes('latest'),
    'STOREFRONT_LATEST_FORBIDDEN');
  // A served bundle must come from a clean tree: a dirty build is not a release artifact.
  require_(manifest.sourceDirty === false, 'STOREFRONT_BUNDLE_DIRTY');
  const script = manifest.script;
  require_(script && typeof script.fileName === 'string' && script.fileName.endsWith('.js'),
    'STOREFRONT_SCRIPT_MISSING');
  require_(/^sha384-[A-Za-z0-9+/]{64}$/.test(script.integrity || ''), 'STOREFRONT_INTEGRITY_MISSING');
  const bytes = require_(readIf(path.join(storefrontRoot, path.basename(script.fileName))),
    'STOREFRONT_BUNDLE_MISSING:' + script.fileName);
  // The loader verifies Subresource Integrity, so the package verifies the same bytes.
  const integrity = 'sha384-' + crypto.createHash('sha384').update(bytes).digest('base64');
  require_(integrity === script.integrity, 'STOREFRONT_INTEGRITY_MISMATCH');
  return {
    sourceCommit: manifest.sourceCommit, version: manifest.version,
    script: script.fileName, integrity, sha256: sha256(release),
  };
}

function checkIngress(candidate, guard) {
  const text = candidate.toString('utf8');
  const zones = guard.toString('utf8');
  const required = [
    'location = /lk/subscriptions/ra-boost/purchase',
    'location = /lk/subscriptions/ra-boost/status',
    'client_max_body_size 16k',
    'proxy_pass http://127.0.0.1:1880;',
  ];
  for (const marker of required) require_(text.includes(marker), 'NGINX_MARKER_MISSING:' + marker);
  require_((text.match(/location = \/lk\/subscriptions\/ra-boost\//g) || []).length === 2, 'NGINX_LOCATIONS_INVALID');
  // The two quotas live in the http block, so the guard is a separate exact artifact.
  for (const zone of ['lk_ra_boost_purchase_by_ip', 'lk_ra_boost_status_by_ip']) {
    require_(text.includes('zone=' + zone), 'NGINX_ZONE_UNUSED:' + zone);
    require_(new RegExp('limit_req_zone[^;]*zone=' + zone).test(zones), 'NGINX_ZONE_MISSING:' + zone);
  }
  return { sha256: sha256(candidate), bytes: candidate.length, guardSha256: sha256(guard), locations: 2 };
}

/**
 * Build the packaged candidate. `root` holds the artifacts by their canonical names.
 */
export function buildReleasePackage({ root, now = Date.now(), state = 'DISABLED' }) {
  const artifacts = collectArtifacts(root);
  const find = (role) => artifacts.filter((entry) => entry.role === role);
  require_(find('nodered-graph').length === 1, 'GRAPH_MISSING');
  require_(find('nodered-rollback-graph').length === 1, 'ROLLBACK_GRAPH_MISSING');
  require_(find('policy-terms').length === 1, 'TERMS_MISSING');
  require_(find('cup-publication-receipt').length === 1, 'CUP_RECEIPT_MISSING');
  require_(find('graph-parity-receipt').length === 1, 'PARITY_RECEIPT_MISSING');
  require_(find('nginx-candidate').length === 1, 'NGINX_MISSING');
  require_(find('storefront-manifest').length === 1, 'STOREFRONT_MANIFEST_MISSING');

  const terms = JSON.parse(fs.readFileSync(path.join(root, 'terms.json'), 'utf8'));
  const termsChecked = checkTerms(terms, now);
  // The owner approved РАбуста as a standalone weekly pass; the add-on contract is not
  // part of this release and must not be shipped by accident.
  require_(terms.saleMode === 'STANDALONE', 'RELEASE_REQUIRES_STANDALONE');
  const graph = readFinalGraph(
    path.join(root, 'graph.flow.json'),
    path.join(root, 'previous.flow.json'),
    {
      gatewayPath: fs.existsSync(path.join(root, 'gateway.js')) ? path.join(root, 'gateway.js') : undefined,
      previousGatewayPath: fs.existsSync(path.join(root, 'previous-gateway.js'))
        ? path.join(root, 'previous-gateway.js') : undefined,
    },
  );
  const receipt = JSON.parse(fs.readFileSync(path.join(root, 'cup-receipt.json'), 'utf8'));
  require_(receipt.digest === termsChecked.termsSha256, 'CUP_RECEIPT_TERMS_MISMATCH');
  require_(receipt.verifiedProductId === PRODUCT_ID, 'CUP_RECEIPT_PRODUCT_MISMATCH');
  require_(Number.isSafeInteger(receipt.version) && receipt.version >= 1, 'CUP_RECEIPT_VERSION_INVALID');
  require_(['ACTIVE', 'SUSPENDED'].includes(receipt.state), 'CUP_RECEIPT_STATE_INVALID');
  require_(typeof receipt.publicationId === 'string' && receipt.publicationId.length >= 8, 'CUP_RECEIPT_ID_INVALID');

  require_(find('nginx-guard').length === 1, 'NGINX_GUARD_MISSING');
  // The entitlement evidence must describe THIS graph and cover both writers, the plan
  // rule and the price router; a receipt for another candidate is refused.
  const parity = JSON.parse(fs.readFileSync(path.join(root, 'parity-receipt.json'), 'utf8'));
  require_(parity.schemaVersion === 1, 'PARITY_RECEIPT_SCHEMA_INVALID');
  require_(SHA256.test(parity.reviewedSourceSha256 || ''), 'PARITY_REVIEWED_SOURCE_INVALID');
  require_(parity.candidateSha256 === graph.final.graphSha256, 'PARITY_RECEIPT_CANDIDATE_MISMATCH');
  require_(Number.isSafeInteger(parity.writers) && parity.writers >= 2, 'PARITY_WRITERS_INVALID');
  require_(parity.planRule === true, 'PARITY_PLAN_RULE_MISSING');
  require_(parity.priceRouter === true, 'PARITY_PRICE_ROUTER_MISSING');
  require_(typeof parity.checkedAt === 'string' && !Number.isNaN(Date.parse(parity.checkedAt)), 'PARITY_CHECKED_AT_INVALID');

  const ingress = checkIngress(
    fs.readFileSync(path.join(root, 'lk.conf')),
    fs.readFileSync(path.join(root, 'lk-guard.conf')),
  );
  const storefront = checkStorefront(path.join(root, 'storefront'));

  const manifest = {
    schemaVersion: 1,
    product: {
      productId: PRODUCT_ID, amountMinor: PRODUCT_AMOUNT_MINOR, durationDays: DURATION_DAYS,
      saleMode: terms.saleMode, tenantKey: terms.tenantKey,
    },
    // Sales stay closed until the owner confirms the product contract and the ЦУП
    // publication; the package records the state it was assembled in.
    state,
    newOrdersEnabled: false,
    artifacts,
    graph: {
      finalSha256: graph.final.graphSha256, nodeCount: graph.final.nodeCount,
      routes: graph.final.routes, rollbackSha256: graph.rollback.graphSha256,
    },
    policy: {
      termsSha256: termsChecked.termsSha256, publicationDigest: terms.publicationDigest,
      validUntilMs: terms.validUntilMs, saleMode: terms.saleMode, scopes: terms.scopes.length,
    },
    cup: {
      publicationId: receipt.publicationId, version: receipt.version, digest: receipt.digest,
      state: receipt.state, verifiedProductId: receipt.verifiedProductId,
    },
    nginx: ingress,
    parity: {
      reviewedSourceSha256: parity.reviewedSourceSha256,
      candidateSha256: parity.candidateSha256,
      writers: parity.writers,
      planRule: parity.planRule,
      priceRouter: parity.priceRouter,
      checkedAt: parity.checkedAt,
    },
    storefront,
    bindings: graph.bindings,
    warnings: graph.warnings,
    install: { order: [...INSTALL_ORDER] },
    rollback: { order: [...ROLLBACK_ORDER] },
  };
  manifest.checksums = sha256(Buffer.from(JSON.stringify({ ...manifest, checksums: null })));
  writePackage(root, manifest, artifacts);
  return manifest;
}

function writePackage(root, manifest, artifacts) {
  fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  fs.writeFileSync(path.join(root, 'SHA256SUMS'), artifacts
    .map((entry) => entry.sha256 + '  ' + entry.path).sort().join('\n') + '\n');
}

/** Recompute every checksum; refuse a package whose bytes or manifest drifted. */
export function verifyReleasePackage({ root }) {
  const manifestPath = path.join(root, 'manifest.json');
  const manifest = JSON.parse(require_(readIf(manifestPath), 'MANIFEST_MISSING').toString('utf8'));
  require_(manifest.schemaVersion === 1, 'MANIFEST_SCHEMA_INVALID');
  const problems = [];
  for (const artifact of manifest.artifacts || []) {
    const bytes = readIf(path.join(root, artifact.path));
    if (!bytes) { problems.push('MISSING:' + artifact.path); continue; }
    if (sha256(bytes) !== artifact.sha256) problems.push('DRIFT:' + artifact.path);
  }
  const expected = sha256(Buffer.from(JSON.stringify({ ...manifest, checksums: null })));
  if (manifest.checksums !== expected) problems.push('MANIFEST_CHECKSUM_INVALID');
  const sums = readIf(path.join(root, 'SHA256SUMS'));
  if (!sums) problems.push('SUMS_MISSING');
  else {
    for (const line of sums.toString('utf8').trim().split('\n')) {
      const [hash, file] = line.split(/\s+/);
      const bytes = readIf(path.join(root, file));
      if (!bytes || sha256(bytes) !== hash) problems.push('SUM_DRIFT:' + file);
    }
  }
  if (manifest.newOrdersEnabled !== false) problems.push('NEW_ORDERS_MUST_STAY_CLOSED_AT_PACKAGE_TIME');
  if (manifest.product?.saleMode !== 'STANDALONE') problems.push('RELEASE_SALE_MODE_INVALID');
  if (!SHA256.test(manifest.graph?.finalSha256 || '')) problems.push('GRAPH_SHA_INVALID');
  if (!SHA256.test(manifest.graph?.rollbackSha256 || '')) problems.push('ROLLBACK_SHA_INVALID');
  if (manifest.graph?.finalSha256 === manifest.graph?.rollbackSha256) problems.push('GRAPH_NOT_DISTINCT');
  if (manifest.nginx?.locations !== 2) problems.push('NGINX_LOCATIONS_INVALID');
  if (manifest.cup?.digest !== manifest.policy?.termsSha256) problems.push('CUP_POLICY_MISMATCH');
  if (manifest.parity?.candidateSha256 !== manifest.graph?.finalSha256) problems.push('PARITY_CANDIDATE_MISMATCH');
  if (manifest.parity?.planRule !== true || manifest.parity?.priceRouter !== true
    || !Number.isSafeInteger(manifest.parity?.writers) || manifest.parity.writers < 2) {
    problems.push('PARITY_EVIDENCE_INCOMPLETE');
  }
  if (!COMMIT.test(manifest.storefront?.sourceCommit || '')) problems.push('STOREFRONT_COMMIT_INVALID');
  return { ok: problems.length === 0, problems, manifest };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, root] = process.argv.slice(2);
  try {
    if (command === 'build' && root) {
      console.log(JSON.stringify(buildReleasePackage({ root: path.resolve(root) }), null, 2));
    } else if (command === 'verify' && root) {
      const result = verifyReleasePackage({ root: path.resolve(root) });
      console.log(JSON.stringify({ ok: result.ok, problems: result.problems }, null, 2));
      if (!result.ok) process.exitCode = 1;
    } else {
      console.error('Usage: node scripts/ra_boost/package_release.mjs build|verify DIR');
      process.exitCode = 2;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
