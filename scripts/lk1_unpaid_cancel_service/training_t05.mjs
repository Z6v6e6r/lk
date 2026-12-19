import { trainingReconciledSeat } from './training_free.mjs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const sha = value => createHash('sha256').update(value).digest('hex');
const guard = 'lib/lk1LiveGatewayGuard.mjs';
const runner = 'run_lk1_unpaid_booking_cancellation.mjs';
const cursor = 'lib/lk1UnpaidScanCursor.mjs';
const sourceFlow = 'a005c01b889b2e236ff8d382807b23d1d9ea95d3b71c3a3c105f31acc436dce4';
export const trainingFlow = '79cc816fd1bce55734e65a91d8775ff96099d49810bcdb8430cd8e1f7f3f4e1b';
export const trainingWarm = 'db47d690bbba0fa14c63950b7538af47341122a4f44b0d48114f3971963527c2';
export const trainingReverse = 'e69996c2ca78a3296a25423b6f63d57c702945bc9dcf49f9ad68ed34a73353c4';
export const trainingRouter = 'b0081a372a6ecfa6c88e81d91d7914b3ae558289594a1cd06a619130705d2928';

function once(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw Error('T05_WORKER_ANCHOR_DRIFT');
  return source.replace(anchor, () => replacement);
}

// Keep the deployed worker cohort, scan order and retry rules. Only this
// profile requires the three existing cursors and an exclusive process lock.
export function bindTrainingWorker(payload, files) {
  const update = (name, value) => {
    payload.set(name, Buffer.from(value));
    files[name] = sha(value);
  };
  const serving = payload.get(guard).toString()
    .replace('250d63a1337b7c155c277cad6580f8c57527473c4fb47ad1201ea35cbb79f494', sourceFlow)
    .replace('5aac02758bff01087d634e0126604e17670d143f0dfe7f0cd6fb549542fc434c',
      '0433790b4b33ceedec67f4d099a58478c62aeeb447252a5181648f2e299bc78b');
  const current = { schema: 1, sourceCommit: '158b690084c18df31d4f86097a70ffe1fe6afa5b',
    files: { ...files, [guard]: sha(serving) } };
  if (sha(JSON.stringify(current, null, 2) + '\n') !== 'f3c6caea5532ecaa3ac7c3aaa99a598a3631136dd121c9feab492d90d9857b7c'
    || Object.keys(files).some(file => sha(payload.get(file)) !== files[file])) throw Error('T05_WORKER_PREIMAGE');
  const trained = serving.replaceAll('lk_subscription_booking_router_20260804', 'lk_training_closed_719');
  if (trained.split('lk_training_closed_719').length !== 3) throw Error('T05_GUARD_ROUTE_DRIFT');
  update(guard, trained.replace(sourceFlow, trainingFlow)
    .replace('0433790b4b33ceedec67f4d099a58478c62aeeb447252a5181648f2e299bc78b', trainingRouter));
  const free = 'lib/lk1FreeCancellationWorker.mjs';
  const proof = readFileSync(new URL('../nodered_lk1_hub_nodes/daily_visit_pre_dispatch_release.js', import.meta.url), 'utf8')
    .split('const lk1PreDispatchContext =')[0];
  const seat = `import { isDeepStrictEqual } from 'node:util';
import { lk1FreeBinding, lk1FreeJobKey, lk1FreeLockKey, lk1FreeNativeOperation,
  lk1FreeServiceDate } from './lk1FreeCancellation.mjs';
${trainingReconciledSeat.toString()}`;
  const step = '    effect = lk1FreeStep(begun.state, input, now());';
  update(free, once(payload.get(free).toString(), step, `    const originalRead = begun.state.stage === 'operation';
${step}
    if (originalRead && effect.kind === 'reply' && effect.payload.state === 'UNVERIFIED'
      && effect.payload.details?.code === 'LK1_FREE_CANCEL_OPERATION_UNSUPPORTED'
      && !shouldStop() && await trainingReconciledSeat(job, operations, input.payload, {
        lk1FreeBinding, lk1FreeJobKey, lk1FreeLockKey, lk1FreeNativeOperation,
        lk1PreDispatchAt, lk1PreDispatchReleaseId, isDeepStrictEqual,
      }) && !shouldStop()) {
      return { state: 'SKIPPED', reason: 'TRAINING_RECONCILED_PREPARED' };
    }`) + '\n' + proof + '\n' + seat);
  const lock = readFileSync(new URL('./training_lock.mjs', import.meta.url), 'utf8');
  const resumed = once(payload.get(cursor).toString(), "if (error?.code !== 'ENOENT') throw error;", 'throw error;');
  update(cursor, once(resumed, 'saved.freeCancelAfterId !== undefined && ', '') + '\n' + lock);
  let body = once(payload.get(runner).toString(), 'import { openLk1UnpaidScanCursor,',
    'import { acquireScanLock, openLk1UnpaidScanCursor,');
  body = once(body, "file: process.env.LK1_UNPAID_CANCEL_CURSOR_FILE || '/var/lib/padlhub-lk1-unpaid-cancel/scan-cursor.json',", 'file: cursorFile,');
  body = once(body, 'let liveGuard;', `const cursorFile = process.env.LK1_UNPAID_CANCEL_CURSOR_FILE;
const invocation = process.env.INVOCATION_ID;
if (!/^[0-9a-f]{32}$/.test(invocation || '')) throw Error('T05_INVOCATION_REQUIRED');
const scanLock = await acquireScanLock(cursorFile, process.env.STATE_DIRECTORY);
let liveGuard;`);
  body = once(body, 'const { MongoClient }', `process.stdout.write(JSON.stringify({
  state: 'SCAN_LOCK_ACQUIRED', pid: process.pid, invocation, device: scanLock.device, inode: scanLock.inode
}) + '\\n');
const { MongoClient }`);
  body = once(body, '} finally {\n  await client?.close();',
    '} finally {\n  try { await client?.close(); } finally { await scanLock.close(); }');
  body = once(body, '  async function scanPhase(', '  let sequence = 0, review = 0;\n  async function scanPhase(');
  const marker = "          if (result.state !== 'SKIPPED'";
  body = once(body, marker, `          if (!['SKIPPED', 'FREE_CANCEL_SHADOW'].includes(result.state)) review++;
` + marker);
  body = once(body, "      const intents = await scanPhase('INTENT', 20);",
    "      sequence++; review = 0;\n      const intents = await scanPhase('INTENT', 20);");
  update(runner, once(body, "      if (!stopped) await scanPhase('UNCLAIMED', 100 - intents - free);",
    `      const unclaimed = stopped ? 0 : await scanPhase('UNCLAIMED', 100 - intents - free);
      if (!shouldStop()) process.stdout.write(JSON.stringify({ state: 'SCAN_CYCLE', invocation,
        pid: process.pid, sequence, intents, free, unclaimed, review }) + '\\n');`));
}

// Retain the incumbent selector branch and its existing profile checks.
// Only the exact T05 bytes may reuse that profile at the next boot.
export function trainingSelector(selector, candidate) {
  if (sha(selector) !== 'c6287e1dcbf76625c8e5848506ca173f2818e854b6ade8f3230c74582862e329'
    || sha(candidate) !== trainingFlow) throw Error('T05_SELECTOR_DRIFT');
  const match = 'digest === "' + sourceFlow + '"';
  return Buffer.from(once(selector.toString(), match, match + ' || digest === "' + trainingFlow + '" || digest === "'
    + trainingWarm + '" || digest === "' + trainingReverse + '"'));
}
