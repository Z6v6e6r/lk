import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { buildRaBoostNginxCandidate, raBoostGuard, sha256 } from '../nginx/prepare_ra_boost_checkout.mjs';

const source = 'server {\n    location = /lk/subscriptions/product { return 401; }\n    location ^~ /lk/ {\n        alias /var/www/html/lk/;\n    }\n}\n';

test('RA Boost ingress installs exactly two exact POST routes before the static /lk/ prefix', () => {
  const built = buildRaBoostNginxCandidate(source, sha256(source));
  assert.equal(built.changed, true);
  assert.ok(built.candidate.includes('location = /lk/subscriptions/product { return 401; }'));
  assert.equal([...built.candidate.matchAll(/location = \/lk\/subscriptions\/ra-boost\/(?:purchase|status) \{/g)].length, 2);
  assert.ok(built.candidate.indexOf('/lk/subscriptions/ra-boost/purchase') < built.candidate.indexOf('location ^~ /lk/'));
  const again = buildRaBoostNginxCandidate(built.candidate, built.candidateSha);
  assert.equal(again.changed, false);
  assert.throws(() => buildRaBoostNginxCandidate(source, 'wrong'));
  assert.throws(() => buildRaBoostNginxCandidate(built.candidate + '    location = /lk/subscriptions/ra-boost/purchase { }\n', sha256(built.candidate + 'x')));
});

test('RA Boost ingress keeps purchase and status quotas separate and body-bounded', () => {
  const location = fs.readFileSync(new URL('../nginx/lk-subscription-ra-boost-location.conf', import.meta.url), 'utf8');
  const guard = raBoostGuard();
  assert.match(location, /zone=lk_ra_boost_purchase_by_ip burst=3 nodelay/);
  assert.match(location, /zone=lk_ra_boost_status_by_ip burst=30 nodelay/);
  assert.match(location, /client_max_body_size 16k/);
  assert.match(location, /if \(\$request_method != POST\) \{ return 405; \}/);
  assert.match(location, /Idempotency-Key/);
  assert.match(location, /proxy_pass http:\/\/127\.0\.0\.1:1880/);
  assert.match(guard, /zone=lk_ra_boost_purchase_by_ip:1m rate=30r\/m/);
  assert.match(guard, /zone=lk_ra_boost_status_by_ip:1m rate=120r\/m/);
});
