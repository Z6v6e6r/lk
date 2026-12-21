// Offline packaging only. Bind the existing 147 service to one reviewed RA function change.
// Do not rebuild it from the storefront branch: that would change cancellation policy.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { upgradeRaBoostCheckout } from '../patch_nodered_ra_boost_checkout.mjs';
import { sha256 } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { verifyWorkspace } from '../verify_nodered_source_origin.mjs';

const prior = '8f7b71c42198379f91d0cf1fa66eb2e2c4f182eb6fcece63ec9deb95e5cc7021';
const next = 'ba521aefea2ff1600e9907dfbbb91ba0744fe0a276cf2d76c80c50dcb9055123';
const manifestHash = 'b3c2e7aa7f2834c93720e3a2e0b891728d3138376a80e652aea460072ebd412a';
const selectorHash = '05f385597731ad64854f6aadcb63a366e8e58d3be2691d23fe1127d5ba8bce4c';
const candidateSelector = '513ab17670f565fce3e7157ae1a8e9d529ac45d204b77c512a1c1fc2230220e5';
const newGuard = '1b866c7219f6e60dff64ca1c037f08d8f8a6ffdc9cfed9262d79006aefc2f633';
const guard = 'lib/lk1LiveGatewayGuard.mjs';

function substitute(text, from, to) {
  assert.equal(text.split(from).length, 2);
  assert(!text.includes(to));
  return text.replace(from, to);
}

export function pairedFiles(selector, workerGuard) {
  assert.equal(sha256(selector), selectorHash, 'Unexpected launcher');
  const pin = 'digest === "' + prior + '"';
  const launcher = substitute(selector.toString(), pin, pin + ' || digest === "' + next + '"');
  assert.equal(sha256(launcher), candidateSelector);
  const updated = substitute(workerGuard.toString(), prior, next);
  assert.equal(sha256(updated), newGuard, 'Unexpected worker');
  return { launcher, updated };
}

function prepare(workspacePath, previousWorker, selectorPath, output) {
  const git = (...args) =>
    execFileSync('git', args, { cwd: new URL('../../', import.meta.url), encoding: 'utf8' }).trim();
  assert.equal(git('status', '--porcelain'), '');
  const commit = git('rev-parse', 'HEAD');
  assert(git('branch', '-r', '--contains', commit));
  const { workspace } = verifyWorkspace(workspacePath);
  const live = fs.readFileSync(join(workspace, 'input/source.flow.json'));
  assert.equal(sha256(live), prior, 'Unexpected source graph');
  const { candidateBytes, contract } = upgradeRaBoostCheckout(live, 'ra-mail-147');
  assert.equal(sha256(candidateBytes), next);
  const read = (file) => fs.readFileSync(join(previousWorker, file));
  const bytes = read('manifest.json');
  assert.equal(sha256(bytes), manifestHash);
  const manifest = JSON.parse(bytes);
  // The trusted manifest fixes all relative paths and digests, including the verifier itself.
  const bundle = Object.entries(manifest.files).map(([file, digest]) => {
    const data = read(file);
    assert.equal(sha256(data), digest, 'Worker drift');
    return [file, data];
  });
  const { launcher, updated } = pairedFiles(fs.readFileSync(selectorPath), read(guard));
  const mkdir = (path) => fs.mkdirSync(path, { mode: 0o700 });
  const write = (file, data) => fs.writeFileSync(join(output, file), data, { mode: 0o600, flag: 'wx' });
  mkdir(output);
  mkdir(join(output, 'worker'));
  mkdir(join(output, 'worker/lib'));
  for (const [file, data] of bundle) write('worker/' + file, file === guard ? updated : data);
  manifest.files[guard] = newGuard;
  manifest.sourceCommit = commit;
  const rendered = JSON.stringify(manifest, null, 2) + '\n';
  write('worker/manifest.json', rendered);
  for (const [file, digest] of Object.entries(manifest.files)) {
    assert.equal(sha256(fs.readFileSync(join(output, 'worker', file))), digest);
  }
  write('selector.next', launcher);
  write('candidate.flow.json', candidateBytes);
  write('contract.json', JSON.stringify(contract, null, 2) + '\n');
  console.log(
    JSON.stringify({ commit, prior, next, manifest: sha256(rendered), launcher: candidateSelector }),
  );
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.equal(process.argv.length, 6, 'Usage: WORKSPACE VERIFIED_WORKER SELECTOR NEW_DIRECTORY');
  prepare(...process.argv.slice(2));
}
