#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BUNDLE_FILES, verifyBundle } from './verify_bundle.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = fs.realpathSync(path.resolve(scriptDir, '../..'));
const sources = new Map([
  ['launch_lk1_unpaid_booking_cancellation.mjs', 'scripts/launch_lk1_unpaid_booking_cancellation.mjs'],
  ['run_lk1_unpaid_booking_cancellation.mjs', 'scripts/run_lk1_unpaid_booking_cancellation.mjs'],
  ['lib/lk1UnpaidBookingCancellation.mjs', 'scripts/lib/lk1UnpaidBookingCancellation.mjs'],
  ['lib/lk1VivaServiceToken.mjs', 'scripts/lib/lk1VivaServiceToken.mjs'],
  ['lib/lk1LiveGatewayGuard.mjs', 'scripts/lib/lk1LiveGatewayGuard.mjs'],
  ['lib/lk1FlowReadTokenAuth.cjs', 'scripts/lib/lk1FlowReadTokenAuth.cjs'],
  ['lib/lk1UnpaidScanCursor.mjs', 'scripts/lib/lk1UnpaidScanCursor.mjs'],
  ['lib/lk1UnpaidMongoFailure.mjs', 'scripts/lib/lk1UnpaidMongoFailure.mjs'],
  ['lib/lk1FreeCancellation.mjs', 'scripts/lib/lk1FreeCancellation.mjs'],
  ['lib/lk1FreeCancellationWorker.mjs', 'scripts/lib/lk1FreeCancellationWorker.mjs'],
  ['package.json', 'scripts/lk1_unpaid_cancel_service/package.json'],
  ['package-lock.json', 'scripts/lk1_unpaid_cancel_service/package-lock.json'],
  ['lk1-unpaid-cancel.service', 'scripts/lk1_unpaid_cancel_service/lk1-unpaid-cancel.service'],
  ['verify_bundle.mjs', 'scripts/lk1_unpaid_cancel_service/verify_bundle.mjs'],
]);

function main(folder, profile) {
  const relative = path.relative(root, folder);
  if (!folder || !path.isAbsolute(folder) || fs.existsSync(folder)
    || !(relative === '..' || relative.startsWith(`..${path.sep}`))) {
    throw new Error('OUTPUT_MUST_BE_NEW_EXTERNAL_ABSOLUTE_DIR');
  }
  const parent = path.dirname(folder), parentStat = fs.lstatSync(parent);
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink()
    || (parentStat.mode & 0o777) !== 0o700 || fs.realpathSync(parent) !== parent) {
    throw new Error('OUTPUT_PARENT_NOT_PRIVATE');
  }
  const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {
    cwd: root, encoding: 'utf8', timeout: 10000,
  });
  if (status.trim()) throw new Error('SOURCE_TREE_NOT_CLEAN');
  const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root, encoding: 'utf8', timeout: 10000,
  }).trim();
  let deployedFreeCancellation;
  if (profile === '--deployed-147') {
    // Keep the installed free-cancellation contract for this worker-only recovery.
    deployedFreeCancellation = execFileSync('git', ['show',
      'f0de6ab9d6e3689ac9c964b81477df4416668a9e:scripts/lib/lk1FreeCancellation.mjs'], {
      cwd: root, timeout: 10000,
    });
    if (crypto.createHash('sha256').update(deployedFreeCancellation).digest('hex')
      !== '8dc9e79554cf7efb6e46ebf418600311c8a638931ea839fdf453fa9c15a7ae70') {
      throw new Error('DEPLOYED_147_FREE_CANCELLATION_DRIFT');
    }
  }
  fs.mkdirSync(folder, { mode: 0o700 });
  fs.mkdirSync(path.join(folder, 'lib'), { mode: 0o700 });
  const files = {};
  for (const file of BUNDLE_FILES) {
    const bytes = deployedFreeCancellation && file === 'lib/lk1FreeCancellation.mjs'
      ? deployedFreeCancellation : fs.readFileSync(path.join(root, sources.get(file)));
    fs.writeFileSync(path.join(folder, file), bytes, { mode: 0o600, flag: 'wx' });
    files[file] = crypto.createHash('sha256').update(bytes).digest('hex');
  }
  fs.writeFileSync(path.join(folder, 'manifest.json'),
    `${JSON.stringify({ schema: 1, sourceCommit, files }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  process.stdout.write(`${JSON.stringify(verifyBundle(folder))}\n`);
}

try {
  const [folder, profile, ...extra] = process.argv.slice(2);
  if (!folder || (profile && profile !== '--deployed-147') || extra.length) {
    throw new Error('Usage: build_bundle.mjs ABSOLUTE_NEW_OUTPUT_DIR [--deployed-147]');
  }
  main(folder, profile);
} catch (error) { console.error(error.message); process.exitCode = 1; }
