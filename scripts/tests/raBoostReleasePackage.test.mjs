/**
 * P0.6 rehearsal: assemble, verify, install and roll back the РАбуста release package
 * on the isolated stand. The installed graph is the exact production composition; the
 * rollback returns the previous preimage, which no longer serves the route.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildReleasePackage, verifyReleasePackage } from '../ra_boost/package_release.mjs';
import { publishPolicy } from '../ra_boost/publish_policy.mjs';
import { buildRaBoostNginxCandidate, raBoostGuard } from '../nginx/prepare_ra_boost_checkout.mjs';
import {
  composeStandGraph, nodeRedAvailable, productId, startStand, termsFor,
} from './support/raBoostStand.mjs';

import { startIsolatedCup } from './support/isolatedCup.mjs';

const uri = process.env.RA_BOOST_MONGO_URI;
// The install rehearsal needs a live node-red; CI without it must skip, not hang.
const skip = !uri || !nodeRedAvailable;
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

async function artifacts(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-boost-package-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { candidate } = composeStandGraph('STANDALONE');
  const graphBytes = Buffer.from(JSON.stringify(candidate, null, 2));
  fs.writeFileSync(path.join(root, 'graph.flow.json'), graphBytes);
  // The rollback preimage is the same live graph without the RA Boost tab.
  const previous = candidate.filter((node) => !String(node.id).startsWith('lk_ra_boost_checkout_'));
  fs.writeFileSync(path.join(root, 'previous.flow.json'), JSON.stringify(previous, null, 2));

  const terms = termsFor('STANDALONE');
  fs.writeFileSync(path.join(root, 'terms.json'), JSON.stringify(terms, null, 2));

  // Entitlement evidence for exactly these graph bytes, as the parity run emits it.
  fs.writeFileSync(path.join(root, 'parity-receipt.json'), JSON.stringify({
    schemaVersion: 1,
    reviewedSourceSha256: 'f8a6e1d4732dabab8f4997dd281470b014e63636ad5234aeaa852d0ac153cd47',
    candidateSha256: sha(graphBytes),
    writers: 2,
    planRule: true,
    priceRouter: true,
    checkedAt: '2026-12-01T00:00:00.000Z',
  }, null, 2));

  const source = 'server {\n    location ^~ /lk/ {\n        alias /var/www/html/lk/;\n    }\n}\n';
  const built = buildRaBoostNginxCandidate(source, sha(source));
  fs.writeFileSync(path.join(root, 'lk.conf'), built.candidate);
  fs.writeFileSync(path.join(root, 'lk-guard.conf'), raBoostGuard());

  const storefront = path.join(root, 'storefront');
  fs.mkdirSync(storefront);
  // Same shape as the real storefront manifest: SRI integrity and a clean-tree flag.
  const bundle = Buffer.from('window.__lkRaBoost="stand";\n');
  fs.writeFileSync(path.join(storefront, 'subscription-storefront.js'), bundle);
  fs.writeFileSync(path.join(storefront, 'release.json'), JSON.stringify({
    version: '20261201T000000Z',
    sourceCommit: '9fb552defc4ecdb166a0f360fabeb4f45e48e9f8',
    sourceDirty: false,
    script: {
      fileName: 'subscription-storefront.js',
      integrity: 'sha384-' + crypto.createHash('sha384').update(bundle).digest('base64'),
    },
  }));

  const cup = await startIsolatedCup({ verifiedProducts: [productId] });
  t.after(() => cup.close());
  const receipt = await publishPolicy({
    cupUrl: cup.url, token: cup.token, terms, publicationId: 'ra-boost-2026-12',
  });
  fs.writeFileSync(path.join(root, 'cup-receipt.json'), JSON.stringify(receipt, null, 2));
  return { root, terms, candidate, previous, receipt };
}

test('the package records exact hashes, a closed sale state and both orders', async (t) => {
  const { root, terms, receipt } = await artifacts(t);
  const manifest = buildReleasePackage({ root });
  assert.equal(manifest.newOrdersEnabled, false);
  assert.equal(manifest.state, 'DISABLED');
  assert.equal(manifest.product.productId, productId);
  assert.equal(manifest.product.saleMode, 'STANDALONE');
  assert.equal(manifest.policy.termsSha256, receipt.digest);
  assert.equal(manifest.cup.version, 1);
  assert.equal(manifest.nginx.locations, 2);
  assert.notEqual(manifest.graph.finalSha256, manifest.graph.rollbackSha256);
  assert.deepEqual(manifest.install.order.slice(0, 2), ['nodered-graph', 'cancellation-gateway']);
  assert.equal(manifest.rollback.order[0], 'close-new-orders');
  assert.deepEqual(manifest.warnings.filter((w) => w === 'CANCELLATION_GATEWAY_NOT_SUPPLIED'),
    ['CANCELLATION_GATEWAY_NOT_SUPPLIED']);
  assert.equal(manifest.parity.candidateSha256, manifest.graph.finalSha256);
  assert.equal(manifest.parity.writers, 2);

  const verified = verifyReleasePackage({ root });
  assert.equal(verified.ok, true, verified.problems.join(','));
  assert.ok(fs.existsSync(path.join(root, 'SHA256SUMS')));
  assert.equal(terms.saleMode, 'STANDALONE');
});

test('a drifted or incomplete package fails verification', async (t) => {
  const { root } = await artifacts(t);
  buildReleasePackage({ root });
  assert.equal(verifyReleasePackage({ root }).ok, true);

  const bundlePath = path.join(root, 'storefront', 'subscription-storefront.js');
  fs.appendFileSync(bundlePath, '// tampered\n');
  const tampered = verifyReleasePackage({ root });
  assert.equal(tampered.ok, false);
  assert.ok(tampered.problems.some((problem) => problem.includes('storefront/')), tampered.problems.join(','));
});

test('a storefront bundle from a dirty tree or with a broken SRI is refused', async (t) => {
  const { root } = await artifacts(t);
  const releasePath = path.join(root, 'storefront', 'release.json');
  const release = JSON.parse(fs.readFileSync(releasePath, 'utf8'));
  fs.writeFileSync(releasePath, JSON.stringify({ ...release, sourceDirty: true }));
  assert.throws(() => buildReleasePackage({ root }), /STOREFRONT_BUNDLE_DIRTY/);

  fs.writeFileSync(releasePath, JSON.stringify({
    ...release, script: { ...release.script, integrity: 'sha384-' + 'A'.repeat(64) },
  }));
  assert.throws(() => buildReleasePackage({ root }), /STOREFRONT_INTEGRITY_MISMATCH/);
});

test('the release refuses the add-on contract; only the approved standalone pass ships', async (t) => {
  const { root } = await artifacts(t);
  fs.writeFileSync(path.join(root, 'terms.json'), JSON.stringify(termsFor('ADDON'), null, 2));
  assert.throws(() => buildReleasePackage({ root }), /RELEASE_REQUIRES_STANDALONE/);
});

test('a package without matching 147 parity evidence is refused', async (t) => {
  const { root } = await artifacts(t);
  const receiptPath = path.join(root, 'parity-receipt.json');
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));

  fs.writeFileSync(receiptPath, JSON.stringify({ ...receipt, candidateSha256: sha(Buffer.from('other graph')) }));
  assert.throws(() => buildReleasePackage({ root }), /PARITY_RECEIPT_CANDIDATE_MISMATCH/);

  fs.writeFileSync(receiptPath, JSON.stringify({ ...receipt, writers: 1 }));
  assert.throws(() => buildReleasePackage({ root }), /PARITY_WRITERS_INVALID/);

  fs.writeFileSync(receiptPath, JSON.stringify({ ...receipt, planRule: false }));
  assert.throws(() => buildReleasePackage({ root }), /PARITY_PLAN_RULE_MISSING/);

  fs.rmSync(receiptPath);
  assert.throws(() => buildReleasePackage({ root }), /PARITY_RECEIPT_MISSING/);
});

test('a package without the isolated ЦУП receipt or with a mismatched policy is refused', async (t) => {
  const { root } = await artifacts(t);
  const receiptPath = path.join(root, 'cup-receipt.json');
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  fs.writeFileSync(receiptPath, JSON.stringify({ ...receipt, digest: 'sha256:' + 'b'.repeat(64) }));
  assert.throws(() => buildReleasePackage({ root }), /CUP_RECEIPT_TERMS_MISMATCH/);

  fs.writeFileSync(receiptPath, JSON.stringify({ ...receipt, verifiedProductId: '00000000-0000-4000-8000-000000000000' }));
  assert.throws(() => buildReleasePackage({ root }), /CUP_RECEIPT_PRODUCT_MISMATCH/);

  fs.rmSync(receiptPath);
  assert.throws(() => buildReleasePackage({ root }), /CUP_RECEIPT_MISSING/);
});

test('install is disabled first, then serves the route, and rollback removes it', { skip }, async (t) => {
  const { root, terms, candidate, previous } = await artifacts(t);
  const manifest = buildReleasePackage({ root });
  assert.equal(manifest.state, 'DISABLED');

  const dbName = () => 'ra_boost_package_' + crypto.randomUUID().replaceAll('-', '');
  const launch = async (flowNodes, options) => {
    const started = await startStand({ mongoUri: uri, dbName: dbName(), flowNodes, terms, ...options });
    t.after(() => started.stop());
    return started;
  };

  // Step 1: install the candidate with the route closed.
  const disabled = await launch(candidate, { enabled: false });
  const refused = await disabled.purchase();
  assert.equal(refused.statusCode, 503);
  assert.equal(refused.payload.code, 'RA_BOOST_CHECKOUT_UNAVAILABLE');
  assert.equal(disabled.state.posts.length, 0);

  // Step 2: the route is enabled but new orders stay closed until the smoke passes.
  const held = await launch(candidate, { enabled: true, newOrders: false });
  const closed = await held.purchase();
  assert.equal(closed.statusCode, 503);
  assert.equal(closed.payload.code, 'RA_BOOST_NEW_ORDERS_DISABLED');

  // Step 3: new orders enabled - one exact order is created.
  const live = await launch(candidate, { enabled: true, newOrders: true });
  const purchase = await live.purchase();
  assert.equal(purchase.statusCode, 200);
  assert.equal(purchase.payload.status, 'AWAITING_PAYMENT');
  assert.equal(live.state.posts.length, 1);

  // Rollback: the previous preimage no longer serves the route at all.
  const rolledBack = await launch(previous, { enabled: true, newOrders: true });
  const gone = await rolledBack.purchase();
  assert.equal(gone.statusCode, 404);
  assert.equal(rolledBack.state.posts.length, 0);
});
