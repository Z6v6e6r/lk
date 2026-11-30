/**
 * P0.2 rehearsal: publish the validated РАбуста policy into an ISOLATED ЦУП stand.
 * The stand is synthetic and local; the production ЦУП adapter remains external.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import {
  assertIsolatedCup, policyDigest, publishPolicy, setPolicyState,
} from '../ra_boost/publish_policy.mjs';
import { validateRaBoostTerms } from '../validate_ra_boost_terms.mjs';
import { termsFor, productId } from './support/raBoostStand.mjs';
import { startIsolatedCup } from './support/isolatedCup.mjs';

const publicationId = 'ra-boost-2026-12';
const canonical = (value) => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value;
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

test('a validated snapshot publishes into an isolated ЦУП with a stable digest', async (t) => {
  const cup = await startIsolatedCup({ verifiedProducts: [productId] });
  t.after(() => cup.close());
  const terms = termsFor('STANDALONE');
  const receipt = await publishPolicy({ cupUrl: cup.url, token: cup.token, terms, publicationId });
  assert.equal(receipt.version, 1);
  assert.equal(receipt.state, 'ACTIVE');
  assert.equal(receipt.digest, validateRaBoostTerms(terms).termsSha256);
  assert.equal(receipt.verifiedProductId, productId);
  assert.equal(receipt.saleMode, 'STANDALONE');
  assert.equal(receipt.cupOrigin, cup.url);
  assert.equal(cup.get(publicationId).policy.saleMode, 'STANDALONE');
});

test('republication of the same snapshot is idempotent and a changed one is versioned', async (t) => {
  const cup = await startIsolatedCup({ verifiedProducts: [productId] });
  t.after(() => cup.close());
  const terms = termsFor('STANDALONE');
  const first = await publishPolicy({ cupUrl: cup.url, token: cup.token, terms, publicationId });
  const again = await publishPolicy({ cupUrl: cup.url, token: cup.token, terms, publicationId });
  assert.equal(first.version, again.version);

  const changed = termsFor('STANDALONE');
  changed.scopes = [...changed.scopes, { targetKind: 'GROUP_TRAINING', stationId: changed.scopes[0].stationId, scopeId: 4588 }];
  changed.publicationDigest = policyDigest(changed);
  const next = await publishPolicy({ cupUrl: cup.url, token: cup.token, terms: changed, publicationId });
  assert.equal(next.version, 2);
  assert.notEqual(next.digest, first.digest);
});

test('the ЦУП refuses an unverified SKU, a wrong digest and inferred coverage', async (t) => {
  const unverified = await startIsolatedCup({ verifiedProducts: [] });
  t.after(() => unverified.close());
  const terms = termsFor('STANDALONE');
  await assert.rejects(
    publishPolicy({ cupUrl: unverified.url, token: unverified.token, terms, publicationId }),
    /CUP_REJECTED:CUP_PRODUCT_NOT_VERIFIED/,
  );

  const cup = await startIsolatedCup({ verifiedProducts: [productId] });
  t.after(() => cup.close());
  const drifted = { ...terms, scopes: [...terms.scopes, { targetKind: 'NEW_GAME', stationId: terms.scopes[0].stationId, scopeId: '55555555-5555-4555-8555-555555555556' }] };
  await assert.rejects(
    publishPolicy({ cupUrl: cup.url, token: cup.token, terms: drifted, publicationId }),
    /TERMS_REJECTED:.*DIGEST_MISMATCH|DIGEST_MISMATCH/,
  );

  const empty = { ...terms, scopes: [] };
  await assert.rejects(
    publishPolicy({ cupUrl: cup.url, token: cup.token, terms: empty, publicationId }),
    /TERMS_REJECTED|SCOPES_REQUIRED/,
  );

  // The ЦУП itself rejects an unapproved benefit matrix, even from a trusted caller.
  const drift = JSON.parse(JSON.stringify(terms));
  drift.benefitRules.groupTrainingDiscountPercent = 40;
  drift.publicationDigest = policyDigest(drift);
  const benefitDrift = await fetch(cup.url + '/cup/policies', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + cup.token },
    body: JSON.stringify({
      contractVersion: 1, publicationId: 'ra-boost-benefit-drift', policy: drift,
      providerEvidence: {
        productId, factsSha256: sha256(JSON.stringify(canonical(drift.providerFacts))),
      },
      termsSha256: sha256(JSON.stringify(canonical(drift))),
    }),
  });
  assert.equal(benefitDrift.status, 409);
  assert.equal((await benefitDrift.json()).code, 'CUP_BENEFIT_RULES_MISMATCH');

  // The ЦУП itself rejects inconsistent provider evidence, even from a trusted caller.
  const response = await fetch(cup.url + '/cup/policies', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + cup.token },
    body: JSON.stringify({
      contractVersion: 1, publicationId, policy: terms,
      providerEvidence: { productId, factsSha256: 'f'.repeat(64) },
      termsSha256: validateRaBoostTerms(terms).termsSha256,
    }),
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, 'CUP_PROVIDER_EVIDENCE_MISMATCH');
  assert.equal(cup.get(publicationId), undefined);
});

test('a publication only targets an isolated ЦУП origin', () => {
  assert.equal(assertIsolatedCup('http://127.0.0.1:3037').origin, 'http://127.0.0.1:3037');
  assert.equal(assertIsolatedCup('http://cup.stand.test:8080').hostname, 'cup.stand.test');
  assert.equal(assertIsolatedCup('http://10.1.2.3:3037').hostname, '10.1.2.3');
  for (const target of ['https://cup.padlhub.ru', 'https://padlhub.ru', 'http://example.com',
    'http://cup.stand.test:8080?token=1', 'file:///etc/passwd']) {
    assert.throws(() => assertIsolatedCup(target), /CUP_TARGET/, target);
  }
});

test('suspension stops new sales without deleting the publication, restore re-enables it', async (t) => {
  const cup = await startIsolatedCup({ verifiedProducts: [productId] });
  t.after(() => cup.close());
  const terms = termsFor('STANDALONE');
  await publishPolicy({ cupUrl: cup.url, token: cup.token, terms, publicationId });

  const suspended = await setPolicyState({
    cupUrl: cup.url, token: cup.token, publicationId, state: 'SUSPENDED',
  });
  assert.equal(suspended.state, 'SUSPENDED');
  assert.equal(cup.get(publicationId).version, 1);

  const restored = await setPolicyState({
    cupUrl: cup.url, token: cup.token, publicationId, state: 'ACTIVE',
  });
  assert.equal(restored.state, 'ACTIVE');
  assert.equal(cup.get(publicationId).policy.productId, productId);
});

test('a publication without a valid id or credentials is refused', async (t) => {
  const cup = await startIsolatedCup({ verifiedProducts: [productId] });
  t.after(() => cup.close());
  const terms = termsFor('STANDALONE');
  await assert.rejects(
    publishPolicy({ cupUrl: cup.url, token: cup.token, terms, publicationId: 'bad' }),
    /PUBLICATION_ID_INVALID/,
  );
  await assert.rejects(
    publishPolicy({ cupUrl: cup.url, token: 'wrong-token', terms, publicationId }),
    /CUP_REJECTED:CUP_AUTH_REQUIRED/,
  );
});
