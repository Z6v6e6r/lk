import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { sha256 } from '../nginx/patch_subscription_booking_proxy.mjs';
import { buildResidencyStatusNginxCandidate, residencyStatusLocation } from '../nginx/prepare_residency_status.mjs';

const baselines = {
  primary: 'server {\n    location ^~ /lk/ {\n        alias /var/www/html/lk/;\n    }\n}\n',
  reserve: fs.readFileSync(new URL('../nginx/lk-reserve.conf', import.meta.url), 'utf8'),
};
for (const [target, before] of Object.entries(baselines)) test('paid status nginx route is narrowly scoped on '+target, () => {
  const location = residencyStatusLocation(target);
  assert.match(location, /location = \/lk\/subscriptions\/residency-status/);
  assert.match(location, /\$request_method = OPTIONS/);
  assert.match(location, /\$request_method != POST/);
  assert.match(location, /client_max_body_size 1k;/);
  assert.match(location, /limit_req zone=lk_subscription_price_preview_by_ip/);
  assert.match(location, /proxy_next_upstream off;/);
  assert.match(location, /Cache-Control "no-store"/);
  if (target === 'reserve') {
    assert.match(location, /proxy_ssl_verify on;/);
    assert.match(location, /proxy_pass https:\/\/padlhub\.su;/);
  } else assert.match(location, /proxy_pass http:\/\/127\.0\.0\.1:1880;/);
  const result = buildResidencyStatusNginxCandidate(before, sha256(before), target);
  assert.equal(result.changed, true);
  assert.equal(result.candidate.replace(location+'\n', ''), before);
  assert.equal(buildResidencyStatusNginxCandidate(result.candidate, result.candidateSha, target).changed,false);
  assert.throws(() => buildResidencyStatusNginxCandidate(before, '0'.repeat(64), target), /SHA mismatch/);
});
