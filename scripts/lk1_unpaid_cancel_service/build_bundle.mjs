#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bindFuture147 } from './future_147.mjs';
import { bindOrbitViva147 } from './orbit_viva_147.mjs';
import { bindLocked147 } from './locked_147.mjs';
import { bindGameSeatWorker } from './game_seat_147.mjs';
import { bindGroupTrainingWorker } from './group_training_147.mjs';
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

// The installed profile is a closed set. Never bind the Orbit implementation to 147 implicitly.
export function readSource(file, deployed147) {
  if (deployed147 && file === 'lib/lk1UnpaidBookingCancellation.mjs') {
    return fs.readFileSync(path.join(scriptDir, 'deployed_147/lk1UnpaidBookingCancellation.mjs'));
  }
  const bytes = fs.readFileSync(path.join(root, sources.get(file)));
  if (!deployed147 || file !== 'lib/lk1LiveGatewayGuard.mjs') return bytes;
  return Buffer.from(bytes.toString('utf8')
    .replace('da92d76f5b679034f70be9b36d6ac8ff60b3f203a3ebafafdca102e425c7a405',
      '250d63a1337b7c155c277cad6580f8c57527473c4fb47ad1201ea35cbb79f494')
    .replace('4c004bd49a37ef75f4751e9d82d7d2554c8ca0aba4916b284c5d6161a4bbae13',
      '5aac02758bff01087d634e0126604e17670d143f0dfe7f0cd6fb549542fc434c'));
}

function main(folder, profile) {
  const deployed147 = profile !== undefined;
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
  const payload = new Map();
  const files = {};
  for (const file of BUNDLE_FILES) {
    const bytes = readSource(file, deployed147);
    payload.set(file, bytes);
    files[file] = crypto.createHash('sha256').update(bytes).digest('hex');
  }
  if (profile === '--orbit-viva-147') {
    bindOrbitViva147(payload, files);
  } else if (profile === '--future-147') {
    bindFuture147(payload, files);
  } else if (profile === '--locked-147') {
    bindLocked147(payload, files);
  } else if (deployed147) {
    const reference = JSON.parse(fs.readFileSync(path.join(scriptDir, 'deployed_147/reference.json'), 'utf8'));
    if (JSON.stringify(files) !== JSON.stringify(reference.files)) throw new Error('DEPLOYED_147_PAYLOAD_DRIFT');
  }
  if (profile === '--group-training-147' || profile === '--game-seat-147') bindGroupTrainingWorker(payload, files);
  if (profile === '--game-seat-147') bindGameSeatWorker(payload, files);
  fs.mkdirSync(folder, { mode: 0o700 });
  fs.mkdirSync(path.join(folder, 'lib'), { mode: 0o700 });
  for (const [file, bytes] of payload) {
    fs.writeFileSync(path.join(folder, file), bytes, { mode: 0o600, flag: 'wx' });
  }
  fs.writeFileSync(path.join(folder, 'manifest.json'),
    `${JSON.stringify({ schema: 1, sourceCommit, files }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  process.stdout.write(`${JSON.stringify(verifyBundle(folder))}\n`);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [folder, profile, ...extra] = process.argv.slice(2);
    if (!folder || extra.length || (profile !== undefined && !['--orbit-viva-147', '--future-147', '--locked-147', '--deployed-147', '--group-training-147', '--game-seat-147'].includes(profile))) {
      throw new Error('Usage: build_bundle.mjs ABSOLUTE_NEW_OUTPUT_DIR [--orbit-viva-147|--future-147|--locked-147|--deployed-147|--group-training-147|--game-seat-147]');
    }
    main(folder, profile);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
