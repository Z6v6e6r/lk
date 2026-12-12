import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { verifyBundle } from '../lk1_unpaid_cancel_service/verify_bundle.mjs';
import { checked, once, transition, workerSource } from './compose.mjs';
import { installed, integratedGraph } from './integrated.mjs';
import { preserveCohort, requireHandoffCursor } from './worker.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = fs.readFileSync;
const save = (f, data) => fs.writeFileSync(f, data, { mode: 0o600, flag: 'wx' });
const json = value => JSON.stringify(value, null, 2) + '\n';
const mkdir = folder => fs.mkdirSync(folder, { mode: 0o700 });
const selectorSha = '60d42b6a175e9fe892637d006b654125c115b4bd74034951b6ee9f3b14568329';
const referenceSha = 'ed8af6bd4379f07cba8c165288d46aa225e5cd4c115a303173c2bc795a33afc2';
const pins = {
  forward: '67e2017cc86e795afc1d89ab074fa76d6032b8ee353def1cf29b10e386180772',
  stop: '4851c6c4d24172e870ed418cd3df8dd3856132e1ef00255fe650575a2af78bef',
};

export function integratedSelector(bytes) {
  const original = checked(bytes, selectorSha).toString();
  // The installed launcher has a comma expression here. Restore strict
  // equality for stock as well as both new digests, just like #656.
  return once(original, ', "' + installed + '"',
    [installed, pins.forward, pins.stop].map(s => ' || digest === "' + s + '"').join(''));
}

function pairedWorker(folder, profile, sourceCommit) {
  const run = 'run_lk1_unpaid_booking_cancellation.mjs';
  const cursor = 'lib/lk1UnpaidScanCursor.mjs';
  const guard = 'lib/lk1LiveGatewayGuard.mjs';
  const build = 'scripts/lk1_unpaid_cancel_service/build_bundle.mjs';
  execFileSync(process.execPath, [build, folder, '--deployed-147'], { cwd: root });
  const manifest = JSON.parse(read(path.join(folder, 'manifest.json')));
  const reference = JSON.parse(checked(read(path.join(root, 'scripts/lk1_unpaid_cancel_service/deployed_147/reference.json')), referenceSha));
  if (manifest.sourceCommit !== sourceCommit || json(manifest.files) !== json(reference.files)) throw Error('LEVEL_WORKER_DRIFT');
  const replace = (file, data) => {
    const target = path.join(folder, file);
    checked(read(target), reference.files[file]);
    fs.writeFileSync(target, data);
    manifest.files[file] = sha256(data);
  };
  const source = file => read(path.join(root, 'scripts', file));
  replace(run, requireHandoffCursor(run, preserveCohort(source(run).toString())));
  replace(cursor, requireHandoffCursor(cursor, source(cursor).toString()));
  const cancellation = 'lib/lk1UnpaidBookingCancellation.mjs';
  replace(cancellation, checked(source(cancellation), workerSource));
  const bound = once(read(path.join(folder, guard), 'utf8'), installed, profile.flow);
  replace(guard, once(bound, '5aac02758bff01087d634e0126604e17670d143f0dfe7f0cd6fb549542fc434c', profile.gateway));
  fs.writeFileSync(path.join(folder, 'manifest.json'), json(manifest));
  return verifyBundle(folder, { expectedManifestSha: sha256(json(manifest)) }).manifestSha256;
}

function packageHost(dir) {
  const files = [
    'src/components/games/bookingLeadTime.ts',
    ...['callback', 'runtime', 'padelDay', 'continuity'].map(f => 'scripts/level_147/' + f + '.mjs'),
    ...['levelCallbackCustody', 'levelStoppedGameJoinRead', 'levelServerRuntime', 'levelWholeCourtRuntime', 'levelWholeCourtTarget',
      'levelWholeCourtDraft', 'levelWholeCourtIssuedDraftRead', 'levelPublicWholeCourtPreparation',
      'levelPadelDayOriginalMutation', 'levelTrainingBookingOwner', 'levelTrainingConnections', 'levelCupTraining',
      'vivaUserAgent', 'lk1FreeCancellation', 'lk1UnpaidBookingCancellation', 'gameCreateScheduleRead',
      'gameCreatePreparationSource', 'subscriptionPricePreviewSources'].map(f => 'scripts/lib/' + f + '.mjs'),
    ...['games_nodes/fn_split_router', 'lk1_hub_nodes/gateway_hooks', 'subscription_price_preview_nodes/router',
      'onboarding_nodes/fn_onboarding_stations', 'level_game_nodes/rule', 'level_game_nodes/d04',
      'training_registration_nodes/managed_replay'].map(f => 'scripts/nodered_' + f + '.js'),
    'node_modules/typescript/package.json', 'node_modules/typescript/LICENSE.txt', 'node_modules/typescript/lib/typescript.js',
  ];
  const hashes = {};
  const ts = 'node_modules/typescript';
  const version = JSON.parse(read(path.join(root, 'package-lock.json'))).packages[ts].version;
  if (version !== JSON.parse(read(path.join(root, ts, 'package.json'))).version) throw Error('LEVEL_HOST_TYPESCRIPT_DRIFT');
  for (const file of files) {
    const data = read(path.join(root, file));
    const target = path.join(dir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    save(target, data);
    hashes[file] = sha256(data);
  }
  execFileSync(process.execPath, ['--input-type=module', '-e',
    "import './scripts/level_147/callback.mjs'; import { connectLevel147 } from './scripts/level_147/runtime.mjs'; await connectLevel147();"],
  { cwd: dir, env: {} });
  return hashes;
}

export function release(liveFile, previousFile, parents, selector, out) {
  const dir = path.dirname(out);
  if (!path.relative(root, out).startsWith('..' + path.sep) || path.resolve(out) !== out
    || fs.realpathSync(dir) !== dir || (fs.statSync(dir).mode & 0o777) !== 0o700) throw Error('PRIVATE_OUTPUT_REQUIRED');
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const head = () => {
    if (git('status', '--porcelain', '--untracked-files=all')) throw Error('LEVEL_DIRTY_SOURCE');
    return git('rev-parse', 'HEAD');
  };
  const sourceCommit = head();
  const live = checked(read(liveFile), installed);
  const launcher = integratedSelector(read(selector));
  const previous = read(previousFile);
  mkdir(out);
  save(path.join(out, 'selector.REVIEW_ONLY.cjs'), launcher);
  const host = packageHost(path.join(out, 'host'));
  const phases = {};
  let from = live;
  for (const phase of ['forward', 'stop']) {
    const { bytes, ...profile } = integratedGraph(live, previous, read(path.join(parents, phase + '-parent.json')), phase,
      read(path.join(parents, 'stop-parent.json')));
    const contract = transition(from, bytes, 'level-integrated-' + phase,
      phase === 'forward' ? installed : pins.forward, pins[phase]);
    save(path.join(out, phase + '.json'), bytes);
    save(path.join(out, phase + '.contract.json'), json(contract));
    const manifestSha256 = pairedWorker(path.join(out, 'worker-' + phase), profile, sourceCommit);
    phases[phase] = { ...profile, manifestSha256, changed: contract.allowedChanges.length, added: contract.allowedAdditions.length };
    from = bytes;
  }
  if (head() !== sourceCommit) throw Error('LEVEL_SOURCE_CHANGED');
  const record = { sourceCommit, stock: installed, selectorSha, candidateSelector: sha256(launcher), referenceSha,
    phases, host, cursor: 'EXISTING_ONLY', newCancellations: 'ZERO_VISITS_ONLY', installation: 'HOLD', activation: 'HOLD' };
  save(path.join(out, 'inventory.json'), json(record));
  return record;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 7) throw Error('Expected LIVE PREVIOUS PARENTS SELECTOR NEW_PRIVATE_OUTPUT');
  console.log(json(release(...process.argv.slice(2))));
}
