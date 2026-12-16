// Offline only. Preserve the running corporate gateway and all existing launcher checks.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { join } from 'node:path';
import { BUNDLE_FILES, verifyBundle } from './lk1_unpaid_cancel_service/verify_bundle.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const from = 'c06ba6d2b6242ebe2a3f4b1d081e09c950b45a4565c152d9727d25326ae51b19';
const to = '45b572339055ed360732bea5d643b66a4ba00a153a3a0261cdc1c57576eada0e';
const [before, selector, source, candidate, output, ...extra] = process.argv.slice(2);
assert(output && !extra.length, 'Expected worker, selector, source, candidate and fresh output directory');
const git = (...args) => execFileSync('git', args, { cwd: new URL('../', import.meta.url), encoding: 'utf8' }).trim();
assert.equal(git('status', '--porcelain'), '', 'Dirty builder');
const commit = git('rev-parse', 'HEAD');
const checked = (file, digest) => {
  const bytes = fs.readFileSync(file);
  assert.equal(hash(bytes), digest, 'Unexpected release input');
  return bytes;
};
checked(source, from);
checked(candidate, to);
verifyBundle(before, { expectedManifestSha: 'acd38f05fcfcdc0bf36982f0c81d11048e3a7feb22586b2303a7f57358cb559c' });
const manifest = JSON.parse(fs.readFileSync(join(before, 'manifest.json')));
const guard = 'lib/lk1LiveGatewayGuard.mjs';
const launcher = checked(selector, '223a155646c425b8f4f25728154dce8e60704b4f2e10c44098ce859d7e7199b8');
const test = 'digest === "' + from + '"';
const next = launcher.toString().replace(test, test + ' || digest === "' + to + '"');
assert.equal(hash(next), '4726972fcae887fc4416d5ad8483fabc1b9b588ecc629199991c7f38d2cba72d');
const bundle = join(output, 'worker');
for (const dir of [output, bundle, join(bundle, 'lib')]) fs.mkdirSync(dir, { mode: 0o700 });
const write = (file, data) => fs.writeFileSync(file, data, { mode: 0o600, flag: 'wx' });
for (const name of BUNDLE_FILES) {
  let bytes = checked(join(before, name), manifest.files[name]);
  if (name === guard) {
    const prefix = "export const LK1_UNPAID_FLOW_SHA256 = '";
    bytes = Buffer.from(bytes.toString().replace(prefix + from, prefix + to));
    assert.equal(hash(bytes), 'd4dcfa5233f726f3209239497644fa6dd42a3b7db93a431132dd153f279b7d3f');
    manifest.files[name] = hash(bytes);
  }
  write(join(bundle, name), bytes);
}
manifest.sourceCommit = commit;
write(join(bundle, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
write(join(output, 'forward.cjs'), next);
console.log(JSON.stringify(verifyBundle(bundle)));
