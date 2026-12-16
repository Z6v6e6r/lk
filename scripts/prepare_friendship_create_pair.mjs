// Offline only. Bind the installed worker and launcher to the exact two-function change.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { join } from 'node:path';
import { BUNDLE_FILES, verifyBundle } from './lk1_unpaid_cancel_service/verify_bundle.mjs';
import { sha256 } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { prepareFriendshipInvoice } from './prepare_friendship_create_invoice.mjs';

const [workspace, before, selector, output, ...extra] = process.argv.slice(2);
assert(output && !extra.length, 'Expected live workspace, worker, selector and fresh output directory');
const git = (...args) => execFileSync('git', args, { cwd: new URL('../', import.meta.url), encoding: 'utf8' }).trim();
assert.equal(git('status', '--porcelain'), '', 'Dirty builder');
const commit = git('rev-parse', 'HEAD');
const { candidateBytes, contract } = prepareFriendshipInvoice(workspace);
const from = 'a06671af40d6ac7ef44e6d4d01b584228096ffe12c9392c4693bddb97cdee120';
const to = '2f54f2806bf855f0221ec80adf26a8e8646e8a7608597df50a6b9c8b73d1e9c5';
assert.equal(contract.sourceSha256, from);
assert.equal(sha256(candidateBytes), to);
verifyBundle(before, { expectedManifestSha: 'b49f65e0ac3f2b869071075fef3fcdc190165596c850d4d2b2cf471a20b5d619' });
const manifest = JSON.parse(fs.readFileSync(join(before, 'manifest.json')));
const launcher = fs.readFileSync(selector);
assert.equal(sha256(launcher), '50b6f80548321fe51ed81bd770a70ef873d5fa968c16345c074f51733207b391');
const anchor = 'digest === "' + from + '"';
const next = launcher.toString().replace(anchor, anchor + ' || digest === "' + to + '"');
assert.equal(sha256(next), 'c632b6f1bcabcfe954f3f75c2bd1063b0907ca6673de6149c3c174386e67b914');
const bundle = join(output, 'worker');
for (const dir of [output, bundle, join(bundle, 'lib')]) fs.mkdirSync(dir, { mode: 0o700 });
const write = (file, data) => fs.writeFileSync(file, data, { mode: 0o600, flag: 'wx' });
for (const name of BUNDLE_FILES) {
  let bytes = fs.readFileSync(join(before, name));
  assert.equal(sha256(bytes), manifest.files[name]);
  if (name === 'lib/lk1LiveGatewayGuard.mjs') {
    const gateway = JSON.parse(candidateBytes).find(n => n.id === 'lk_subscription_booking_router_20260804');
    const old = 'cf67494fe6538d1443bfe1ba9fc9346dc1656214ee4a8f3721aee2201c312d05';
    const prefix = label => "export const LK1_UNPAID_" + label + "_SHA256 = '";
    bytes = Buffer.from(bytes.toString().replace(prefix('FLOW') + from, prefix('FLOW') + to)
      .replace(prefix('GATEWAY') + old, prefix('GATEWAY') + sha256(gateway.func)));
    assert.equal(sha256(bytes), '0fa3fc5b72513c2c71fbf723d9e43918db93cbbfdea422eef7345ad22523744c');
    manifest.files[name] = sha256(bytes);
  }
  write(join(bundle, name), bytes);
}
manifest.sourceCommit = commit;
write(join(bundle, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
write(join(output, 'selector.next'), next);
write(join(output, 'candidate.flow.json'), candidateBytes);
write(join(output, 'contract.json'), JSON.stringify(contract, null, 2) + '\n');
console.log(JSON.stringify(verifyBundle(bundle)));
