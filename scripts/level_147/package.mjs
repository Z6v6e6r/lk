import fs from 'node:fs';
import { preserveCohort, requireHandoffCursor } from './worker.mjs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { checked, compose, composeCombined, once, stock, transition, workerSource } from './compose.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = fs.readFileSync;
const save = (file, bytes) => fs.writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' });
const json = value => JSON.stringify(value, null, 2) + '\n';
const mkdir = folder => fs.mkdirSync(folder, { mode: 0o700 });
const selectorSha = 'cb0961015c3accb0b1058f4cc2eba824bd0c324d734cd3ff3fa121a506bf33c6';
const baseManifest = '981aadb61ca9b58c69457c68005456f587f11f7e1d7843dc6633973b949940b0';
const outputs = {
  'GAME-TRAINING': {
    forward: '53357101f802a00e3d2287be419fc122a7c9ccc442ff22e0a04fd6ef5a64c5de',
    stop: '6ca2d050cfdfb6ea28ad7d8ef2cb95f7c0ae6533c8c61e836f8d8633f20c6cdc',
  },
  'GAME': {
    forward: '1efdb14317ed08ecc83874c88eacfbcd96b70a26e19b0faaf338af50b5c2d342',
    stop: '76d8d4ef711b4bbe68f55d1922be6ea6a85ba2d710807395dbd87f217744ac1e',
  },
  'TRAINING': {
    forward: 'fd513812f0bf1cf6fecf878eba60ececbdc65066b5d88ed4b66db023bf36f5bc',
    stop: '3f0e2dfc19ad875f0b3ed8cb3c3595341f857cdddda5e1da84a6b8913eb5b2e9',
  },
  'TRAINING-PD': {
    forward: 'e9cfd615075677e90edf0ce91e7e729f6bb85317ecbf939719457e3325b09376',
    stop: '0a8ea4f4dd83777f8a2d49d8ab599c1c6c1588aedee0eb96f1f9183c71c94a6e',
  },
};

// Keep the reviewed 147 runner, Mongo error handling and deployed free-cancel
// helpers. Pin each graph and retain the current zero-visit cancellation scope.
function buildWorker(base, folder, profile, sourceCommit) {
  const prior = JSON.parse(checked(read(path.join(base, 'manifest.json')), baseManifest));
  const files = {};
  mkdir(folder);
  mkdir(path.join(folder, 'lib'));
  for (const [file, digest] of Object.entries(prior.files)) {
    let bytes = checked(read(path.join(base, file)), digest);
    if (file === 'lib/lk1UnpaidBookingCancellation.mjs') {
      bytes = checked(read(path.join(root, 'scripts', file)), workerSource);
    } else if (file === 'run_lk1_unpaid_booking_cancellation.mjs') {
      bytes = Buffer.from(preserveCohort(bytes.toString()));
    } else if (file === 'lib/lk1LiveGatewayGuard.mjs') {
      const flow = once(bytes.toString(), 'a1463fc266e0c5f0ef2de7c7da3432325920db11f93865ba3a2975289934d687', profile.flow);
      bytes = Buffer.from(once(flow, '78524448d9991f93988bed8ed61443678e069bc43656cefc4d8e05d253b4ed5e', profile.gateway));
    }
    if (file === 'lib/lk1UnpaidScanCursor.mjs' || file === 'run_lk1_unpaid_booking_cancellation.mjs')
      bytes = Buffer.from(requireHandoffCursor(file, bytes.toString()));
    save(path.join(folder, file), bytes);
    files[file] = sha256(bytes);
  }
  const manifest = json({ schema: 1, sourceCommit, files });
  save(path.join(folder, 'manifest.json'), manifest);
  return sha256(manifest);
}

export function buildKit(name, live, parentDir, acceptedDir, out) {
  if (!Object.hasOwn(outputs, name)) throw Error('LEVEL_PROFILE_INVALID');
  checked(live, stock);
  const dir = path.dirname(out);
  const outside = path.relative(root, out).startsWith('..' + path.sep);
  if (!outside || path.resolve(out) !== out || fs.realpathSync(dir) !== dir
    || (fs.statSync(dir).mode & 0o777) !== 0o700) throw Error('PRIVATE_OUTPUT_REQUIRED');
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  if (git('status', '--porcelain', '--untracked-files=all')) throw Error('LEVEL_DIRTY_SOURCE');
  const sourceCommit = git('rev-parse', 'HEAD');
  const combinedProfile = name === 'GAME-TRAINING';
  const route = name === 'GAME' ? 'GAME' : 'TRAINING';
  const pins = outputs[name];
  const phases = {};
  const data = {};
  const selector = checked(read(path.join(parentDir, 'selector-active.cjs')), selectorSha).toString();
  const match = 'digest === "' + stock + '"';
  const extension = [pins.forward, pins.stop].map(s => ' || digest === "' + s + '"').join('');
  const selected = once(selector, match, match + extension);
  if (once(selected, extension, '') !== selector) throw Error('LEVEL_SELECTOR_DRIFT');
  for (const phase of ['forward', 'stop']) {
    const combined = read(path.join(acceptedDir, 'private', 'game637-' + phase + '.native.json'));
    const { bytes, ...profile } = combinedProfile ? composeCombined({ live, combined, phase }) : compose({
      live, combined, phase, route, padelDay: name === 'TRAINING-PD',
      parent: read(path.join(parentDir, route === 'GAME' ? 'game637-' + phase + '.native.json' : 'training-graph.json')),
    });
    data[phase] = checked(bytes, pins[phase]);
    phases[phase] = profile;
  }
  const forward = transition(live, data.forward, 'level-' + name.toLowerCase() + '-forward', stock, pins.forward);
  const stop = transition(data.forward, data.stop, 'level-' + name.toLowerCase() + '-stop', pins.forward, pins.stop);
  mkdir(out);
  save(path.join(out, 'selector.REVIEW_ONLY.cjs'), selected);
  for (const phase of ['forward', 'stop']) {
    save(path.join(out, phase + '.json'), data[phase]);
    save(path.join(out, phase + '.contract.json'), json(phase === 'forward' ? forward : stop));
    phases[phase].manifestSha256 = buildWorker(path.join(acceptedDir, 'game-637/worker-forward'),
      path.join(out, 'worker-' + phase), phases[phase], sourceCommit);
  }
  const receipt = { name, sourceCommit, stock, selectorSha, candidateSelector: sha256(selected),
    accepted: '8fb40a0a3999a6bc6c7414e44931a952952b9a1a', baseManifest, phases, newCancellations: 'ZERO_VISITS_ONLY', installation: 'HOLD', activation: 'HOLD' };
  Object.assign(receipt, { padelDay: name === 'TRAINING-PD' ? 'ORIGINAL_ONLY' : 'UNCHANGED',
    callback: 'UNCHANGED', cursor: 'EXISTING_ONLY' });
  if (name === 'TRAINING-PD') {
    receipt.host = {};
    for (const dir of ['level_147', 'lib']) mkdir(path.join(out, dir));
    for (const file of ['level_147/padelDay.mjs', 'lib/levelPadelDayOriginalMutation.mjs',
      'lib/lk1UnpaidBookingCancellation.mjs', 'lib/lk1FreeCancellation.mjs']) {
      const bytes = read(path.join(root, 'scripts', file));
      save(path.join(out, file), bytes);
      receipt.host[file] = sha256(bytes);
    }
  }
  // No receipt on partial output. This tool performs no installation or switching.
  save(path.join(out, 'inventory.json'), json(receipt));
  return receipt;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [name, liveFile, parentDir, acceptedDir, out, ...extra] = process.argv.slice(2);
  if (!out || extra.length) throw Error('Expected PROFILE STOCK_FILE PARENT_DIR ACCEPTED_DIR NEW_PRIVATE_OUTPUT');
  console.log(json(buildKit(name, read(liveFile), parentDir, acceptedDir, out)));
}
