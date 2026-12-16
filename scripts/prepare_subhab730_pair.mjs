// Offline only. Preserve the running corporate gateway and all existing launcher checks.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { join } from 'node:path';
import { BUNDLE_FILES, verifyBundle } from './lk1_unpaid_cancel_service/verify_bundle.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const from = '1edab92da1d98dadc391b4c23e466538f29b41342cf3955e00d9da0990c89291';
const to = '01ca1137827359d698fbff59d5db9d57c44b93fdd3982a9ac8f39793c671bf81';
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
verifyBundle(before, { expectedManifestSha: 'e7a6498de3fe0eaa1f9e7d59c448cfd643bbff336d2c363c0633dbefe9fba993' });
const manifest = JSON.parse(fs.readFileSync(join(before, 'manifest.json')));
const guard = 'lib/lk1LiveGatewayGuard.mjs';
const launcher = checked(selector, '76ff3f3d22e2317c22ebc85578f6f8256452d82736fc5971dc65d918af989697');
const test = 'digest === "' + from + '"';
const next = launcher.toString().replace(test, test + ' || digest === "' + to + '"');
assert.equal(hash(next), '252b28dfe16145e4a6070f26ca080d5d844013c4fed0547ae4748013de3d73fd');
const bundle = join(output, 'worker');
for (const dir of [output, bundle, join(bundle, 'lib')]) fs.mkdirSync(dir, { mode: 0o700 });
const write = (file, data) => fs.writeFileSync(file, data, { mode: 0o600, flag: 'wx' });
for (const name of BUNDLE_FILES) {
  let bytes = checked(join(before, name), manifest.files[name]);
  if (name === guard) {
    const prefix = "export const LK1_UNPAID_FLOW_SHA256 = '";
    bytes = Buffer.from(bytes.toString().replace(prefix + from, prefix + to));
    assert.equal(hash(bytes), 'defe35b0bad0dea4be905d108a6a242549f60ad60420fb0b22d39c85c3b165af');
    manifest.files[name] = hash(bytes);
  }
  write(join(bundle, name), bytes);
}
manifest.sourceCommit = commit;
write(join(bundle, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
write(join(output, 'forward.cjs'), next);
console.log(JSON.stringify(verifyBundle(bundle)));
