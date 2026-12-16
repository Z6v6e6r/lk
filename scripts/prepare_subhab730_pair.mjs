// Offline only. Preserve the running corporate gateway and all existing launcher checks.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { join } from 'node:path';
import { BUNDLE_FILES, verifyBundle } from './lk1_unpaid_cancel_service/verify_bundle.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const from = '020008fe0cbe9e6b9c6449c0ea89fbf817f3ee784b4b98322a26a71db3b773b0';
const to = '41f214ff5c08cb117c79aa9e7127425efaa2520b0bd8be51a8a0014b7a22b6be';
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
verifyBundle(before, { expectedManifestSha: '5db2eecd36ece1ef20eac0c28d2cc964e8f85c7e6da2dc823f33dc343302ecfc' });
const manifest = JSON.parse(fs.readFileSync(join(before, 'manifest.json')));
const guard = 'lib/lk1LiveGatewayGuard.mjs';
const launcher = checked(selector, '700755bca619d644ebdad598f52e8d750ef17d5b29deb5fb790df9fe16f53664');
const test = 'digest === "' + from + '"';
const next = launcher.toString().replace(test, test + ' || digest === "' + to + '"');
assert.equal(hash(next), 'ed3961d67646ffb8eb7b9f4ba120cc37650a06b0c285bd637369d29330729cb0');
const bundle = join(output, 'worker');
for (const dir of [output, bundle, join(bundle, 'lib')]) fs.mkdirSync(dir, { mode: 0o700 });
const write = (file, data) => fs.writeFileSync(file, data, { mode: 0o600, flag: 'wx' });
for (const name of BUNDLE_FILES) {
  let bytes = checked(join(before, name), manifest.files[name]);
  if (name === guard) {
    const prefix = "export const LK1_UNPAID_FLOW_SHA256 = '";
    bytes = Buffer.from(bytes.toString().replace(prefix + from, prefix + to));
    assert.equal(hash(bytes), 'd22c466da65cc974fe4ab7a264a33b6abd5f5ebfefefed42db5c4b8a9e5cc84b');
    manifest.files[name] = hash(bytes);
  }
  write(join(bundle, name), bytes);
}
manifest.sourceCommit = commit;
write(join(bundle, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
write(join(output, 'forward.cjs'), next);
console.log(JSON.stringify(verifyBundle(bundle)));
