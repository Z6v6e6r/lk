#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bindGameSeatWorker } from './game_seat_147.mjs';
import { bindGroupTrainingWorker } from './group_training_147.mjs';
import { bindSubhubWorker } from './subhub_147.mjs';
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
function readSource(file, deployed147) {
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
  if (deployed147) {
    const reference = JSON.parse(fs.readFileSync(path.join(scriptDir, 'deployed_147/reference.json'), 'utf8'));
    if (JSON.stringify(files) !== JSON.stringify(reference.files)) throw new Error('DEPLOYED_147_PAYLOAD_DRIFT');
  }
  const raBoost = profile === '--ra-boost-727-147';
  const joinInvoice = raBoost || profile === '--join-invoice-147';
  const zavidovo = joinInvoice || profile === '--zavidovo-147';
  const organizer = zavidovo || profile === '--organizer-return-147';
  const receipt = organizer || profile === '--game-seat-receipt-147';
  const friendshipQuota = receipt || profile === '--friendship-quota-147' || profile === '--create-speed-147';
  const paidGroup = profile === '--paid-group-147' || friendshipQuota;
  const paidJoin = profile === '--paid-join-147' || paidGroup;
  const subhub = profile === '--subhub-147' || paidJoin;
  const gameSeat = profile === '--game-seat-147' || subhub;
  if (profile === '--group-training-147' || gameSeat) bindGroupTrainingWorker(payload, files);
  if (gameSeat) bindGameSeatWorker(payload, files);
  if (subhub) bindSubhubWorker(payload, files);
  if (paidJoin) {
    // Preserve all installed behavior. Bind only the native disk bytes and booking router.
    const guard = 'lib/lk1LiveGatewayGuard.mjs';
    const before = payload.get(guard);
    const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
    if (sha(before) !== '2883bf40894688225a8519246bcf531ae8b8690790f8b5e1c68a4bdff29fb3b9') {
      throw Error('PAID_JOIN_WORKER_PREIMAGE');
    }
    const after = Buffer.from(before.toString()
      .replace('fbccb47f79e9c0f7ceec8caf2c19e784a15eeb3c7240f3c2145c1660a8308666',
        '360e506b3816e8aaeef10b37a5a297769aef2587fa25a1582470ad33944a95bd')
      .replace('96c563dd3d170624d41a5b87f4204cc1680a691d01dad4eb46763280937c4607',
        '13061a30637085a77684e70fdf7b44fe84c8f0655d22dfa75d6662506012ece7'));
    if (sha(after) !== '8c4586c9cb72176a37884fdd12ca863a796f1430ce29614e25a6e98ebd7fdcf9') {
      throw Error('PAID_JOIN_WORKER_DRIFT');
    }
    payload.set(guard, after);
    files[guard] = sha(after);
  }
  if (paidGroup) {
    // PR 686 changes only the booking function. Pin the native four-space graph.
    const guard = 'lib/lk1LiveGatewayGuard.mjs';
    const after = Buffer.from(payload.get(guard).toString()
      .replace('360e506b3816e8aaeef10b37a5a297769aef2587fa25a1582470ad33944a95bd',
        '445bcbee7ff883190789dabad826336c1309eb626abdd93dff5ccb7a470c079c')
      .replace('13061a30637085a77684e70fdf7b44fe84c8f0655d22dfa75d6662506012ece7',
        '4edfcbfd082bf3a17936d13770df1e397014fdc234e9842eaf1ce7a226e22bfe'));
    const digest = crypto.createHash('sha256').update(after).digest('hex');
    if (digest !== 'e11eb496143cd12dc2fc82a19f0a23524789f8cde66b25468fc838d395f68fb1') {
      throw Error('PAID_GROUP_WORKER_DRIFT');
    }
    payload.set(guard, after);
    files[guard] = digest;
  }
  if (friendshipQuota) {
    // LK #702 changes three monthly quota functions. Preserve the booking router pin.
    const guard = 'lib/lk1LiveGatewayGuard.mjs';
    const after = Buffer.from(payload.get(guard).toString().replace(
      '445bcbee7ff883190789dabad826336c1309eb626abdd93dff5ccb7a470c079c',
      '6461249185ce72cce9c60999a465e50c040871c375373cdf97c29d29eb62ea4d'));
    const digest = crypto.createHash('sha256').update(after).digest('hex');
    if (digest !== '21629c63f547dfe42ad8eb33e55ea8bbf962cd88794fd411b4f134c5ec447fd8') {
      throw Error('FRIENDSHIP_QUOTA_WORKER_DRIFT');
    }
    payload.set(guard, after);
    files[guard] = digest;
  }
  if (receipt || profile === '--create-speed-147') {
    // LK #707 changes the graph and booking router. Keep the installed cancellation policy.
    const guard = 'lib/lk1LiveGatewayGuard.mjs';
    const after = Buffer.from(payload.get(guard).toString()
      .replace('6461249185ce72cce9c60999a465e50c040871c375373cdf97c29d29eb62ea4d',
        'f61d7b5d718566d96d02e3a753f1935cb8b138703799e3ccabe3a7dc50612098')
      .replace('4edfcbfd082bf3a17936d13770df1e397014fdc234e9842eaf1ce7a226e22bfe',
        '647b3fc78f92f59ae90f38ba45fa67f4eb4ff5999fb5d646892f5c8f8958817e'));
    const digest = crypto.createHash('sha256').update(after).digest('hex');
    if (digest !== '26f4ef3a793477c1684d3c06bbd0b8ef6bebdc66bf2ce26bc9c715cef5b14477') {
      throw Error('CREATE_SPEED_WORKER_DRIFT');
    }
    payload.set(guard, after);
    files[guard] = digest;
  }
  if (receipt) {
    // Pair only the reviewed #706 receipt over the #707 installed protocol.
    const guard = 'lib/lk1LiveGatewayGuard.mjs';
    const after = Buffer.from(payload.get(guard).toString()
      .replace('f61d7b5d718566d96d02e3a753f1935cb8b138703799e3ccabe3a7dc50612098',
        '6f3ddf5eb7d0b4b4659d9a4e7a3b990f56beb49a6e42a280d5fb9b74eaad91ba')
      .replace('647b3fc78f92f59ae90f38ba45fa67f4eb4ff5999fb5d646892f5c8f8958817e',
        '0433790b4b33ceedec67f4d099a58478c62aeeb447252a5181648f2e299bc78b'));
    const digest = crypto.createHash('sha256').update(after).digest('hex');
    if (digest !== 'bb08e993700d59b690c73f14454251b226b2a0c71313b78465072224eb954892') {
      throw Error('GAME_SEAT_RECEIPT_WORKER_DRIFT');
    }
    payload.set(guard, after);
    files[guard] = digest;
  }
  if (organizer) {
    // LK #716 changes only the graph pin over the installed #706 profile.
    const guard = 'lib/lk1LiveGatewayGuard.mjs';
    const after = Buffer.from(payload.get(guard).toString().replace(
      '6f3ddf5eb7d0b4b4659d9a4e7a3b990f56beb49a6e42a280d5fb9b74eaad91ba',
      'a005c01b889b2e236ff8d382807b23d1d9ea95d3b71c3a3c105f31acc436dce4'));
    const digest = crypto.createHash('sha256').update(after).digest('hex');
    if (digest !== '68f9a19c730ecbfb80f2b33e4b1d4afbfb4dcf679b5402d3e0bfbf8662f09514') {
      throw Error('ORGANIZER_RETURN_WORKER_DRIFT');
    }
    payload.set(guard, after);
    files[guard] = digest;
  }
  if (zavidovo) {
    // The opening changes the graph and the subscription gateway, never the cancellation policy.
    const guard = 'lib/lk1LiveGatewayGuard.mjs';
    const after = Buffer.from(payload.get(guard).toString()
      .replace('a005c01b889b2e236ff8d382807b23d1d9ea95d3b71c3a3c105f31acc436dce4',
        'dee57e042d03eccb5737b61960eb0f3c6a264b939b7a5208f0c7a15cd1cc644e')
      .replace('0433790b4b33ceedec67f4d099a58478c62aeeb447252a5181648f2e299bc78b',
        'e4f7b5f6444dc3cbcfb9822110f4ca4dba11d7ac72611ea9cbcbb6895454e4de'));
    const digest = crypto.createHash('sha256').update(after).digest('hex');
    if (digest !== 'df8e525f2565421c6c73937a9672b82793e6acdd9dd1d1874099cbb56ee43bdf') {
      throw Error('ZAVIDOVO_WORKER_DRIFT');
    }
    payload.set(guard, after);
    files[guard] = digest;
  }
  if (joinInvoice) {
    // Keep the installed cancellation policy and bind the two reviewed JOIN digests.
    const guard = 'lib/lk1LiveGatewayGuard.mjs';
    const after = Buffer.from(payload.get(guard).toString()
      .replace('dee57e042d03eccb5737b61960eb0f3c6a264b939b7a5208f0c7a15cd1cc644e',
        '53e5b6d9c20306b72b04225f5a05f47f9e5b8013686de6983966847de4f2228c')
      .replace('e4f7b5f6444dc3cbcfb9822110f4ca4dba11d7ac72611ea9cbcbb6895454e4de',
        'a75a23e7e29f90d4cab3aaaf1ae716f887442818ac13feb580c5f178a01c5058'));
    const digest = crypto.createHash('sha256').update(after).digest('hex');
    if (digest !== '503bc38a6deaa59520d1b0a400952c9248113a11969237603229098969454365') {
      throw Error('JOIN_INVOICE_WORKER_DRIFT');
    }
    payload.set(guard, after);
    files[guard] = digest;
  }
  if (raBoost) {
    // #727 changes only the RA Boost checkout function. Keep the #725 gateway and policy.
    const guard = 'lib/lk1LiveGatewayGuard.mjs';
    const after = Buffer.from(payload.get(guard).toString().replace(
      '53e5b6d9c20306b72b04225f5a05f47f9e5b8013686de6983966847de4f2228c',
      'd9ae1639b4b52c409a2ad5f8ee173dfb1a26cd177cf23e5acdd82e1ee101b934'));
    const digest = crypto.createHash('sha256').update(after).digest('hex');
    if (digest !== '38b37a76108d5a125c8a37e2071ea87d6f2bbb1de26b7f209ee859a2c54325ef') {
      throw Error('RA_BOOST_WORKER_DRIFT');
    }
    payload.set(guard, after);
    files[guard] = digest;
  }
  fs.mkdirSync(folder, { mode: 0o700 });
  fs.mkdirSync(path.join(folder, 'lib'), { mode: 0o700 });
  for (const [file, bytes] of payload) {
    fs.writeFileSync(path.join(folder, file), bytes, { mode: 0o600, flag: 'wx' });
  }
  fs.writeFileSync(path.join(folder, 'manifest.json'),
    `${JSON.stringify({ schema: 1, sourceCommit, files }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  process.stdout.write(`${JSON.stringify(verifyBundle(folder))}\n`);
}

try {
  const [folder, profile, ...extra] = process.argv.slice(2);
  if (!folder || extra.length || (profile !== undefined && !['--deployed-147', '--group-training-147', '--game-seat-147', '--subhub-147', '--paid-join-147', '--paid-group-147', '--friendship-quota-147', '--create-speed-147', '--game-seat-receipt-147', '--organizer-return-147', '--zavidovo-147', '--join-invoice-147', '--ra-boost-727-147'].includes(profile))) {
    throw new Error('Usage: build_bundle.mjs ABSOLUTE_NEW_OUTPUT_DIR [--deployed-147|--group-training-147|--game-seat-147|--subhub-147|--paid-join-147|--paid-group-147|--friendship-quota-147|--create-speed-147|--game-seat-receipt-147|--organizer-return-147|--zavidovo-147|--join-invoice-147|--ra-boost-727-147]');
  }
  main(folder, profile);
} catch (error) { console.error(error.message); process.exitCode = 1; }
