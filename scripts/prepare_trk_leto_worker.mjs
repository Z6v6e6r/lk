// Rebind the installed, already verified cancellation service without changing its logic.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BUNDLE_FILES, verifyBundle } from './lk1_unpaid_cancel_service/verify_bundle.mjs';
import { sha256 } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { before as paidSource, preparePaid } from './prepare_trk_leto_paid.mjs';
import { preparePiter, piterSource } from './prepare_trk_leto_piter_visit.mjs';
import { prepareNetwork, networkSource } from './prepare_trk_leto_network.mjs';
import { prepareSpecial, specialSource } from './prepare_trk_leto_special.mjs';
import { booking, prepare } from './prepare_trk_leto.mjs';

export function rebind(before, manifestSha, live, sourceSha, candidate, commit, output, grantPin) {
  assert.match(manifestSha, /^[a-f0-9]{64}$/);
  assert.match(commit, /^[a-f0-9]{40}$/);
  verifyBundle(before, { expectedManifestSha: manifestSha });
  const expected = sourceSha === piterSource ? preparePiter(live, grantPin)
    : sourceSha === networkSource ? prepareNetwork(live)
    : sourceSha === specialSource ? prepareSpecial(live)
    : sourceSha === paidSource ? preparePaid(live) : prepare(live, sourceSha);
  assert(candidate.equals(expected.candidateBytes), 'Graph mismatch');
  const manifest = JSON.parse(fs.readFileSync(join(before, 'manifest.json')));
  const guard = 'lib/lk1LiveGatewayGuard.mjs';
  const read = file => fs.readFileSync(join(before, file));
  const gateway = bytes => sha256(JSON.parse(bytes).find(n => n.id === booking[0]).func);
  let patched = read(guard).toString();
  for (const [name, oldHash, newHash] of [
    ['FLOW', sourceSha, sha256(candidate)], ['GATEWAY', gateway(live), gateway(candidate)],
  ]) {
    const prefix = 'export const LK1_UNPAID_' + name + '_SHA256 = ';
    assert.equal(patched.split(prefix).length, 2);
    assert(patched.includes(prefix + "'" + oldHash + "';"));
    patched = patched.replace(prefix + "'" + oldHash, prefix + "'" + newHash);
  }
  fs.mkdirSync(output, { mode: 0o700 });
  fs.mkdirSync(join(output, 'lib'), { mode: 0o700 });
  const write = (file, data) => fs.writeFileSync(join(output, file), data, { mode: 0o600, flag: 'wx' });
  for (const file of BUNDLE_FILES) write(file, file === guard ? patched : read(file));
  manifest.files[guard] = sha256(patched);
  manifest.sourceCommit = commit;
  write('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  return verifyBundle(output);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [before, manifestSha, live, sourceSha, candidate, commit, output, pinFile] = process.argv.slice(2);
  const git = (...args) => execFileSync('git', args, { cwd: new URL('../', import.meta.url), encoding: 'utf8' }).trim();
  assert.equal(git('status', '--porcelain'), '', 'Dirty builder');
  assert.equal(git('rev-parse', 'HEAD'), commit, 'Wrong builder commit');
  assert(git('branch', '-r', '--contains', commit), 'Unpublished builder commit');
  console.log(JSON.stringify(rebind(before, manifestSha, fs.readFileSync(live), sourceSha,
    fs.readFileSync(candidate), commit, output, pinFile === undefined ? undefined : fs.readFileSync(pinFile, 'utf8').trim())));
}
