import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertHubOutputPath } from './patch_live_lk1_hub.mjs';
import { residencyReplace } from './lib/residencyBookingSources.mjs';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';

const source = readFileSync(new URL('./nodered_residency_booking_nodes/day-tournament.js', import.meta.url), 'utf8');
const hash = value => createHash('sha256').update(value).digest('hex');
const amount = '  ...(body.expectedTournamentDiscount !== undefined ? { expectedTournamentDiscount: body.expectedTournamentDiscount } : {}),';
const exercise = 'if (ctx.step === "exercise") {';
const result = "if (ctx.step==='residency_context') {";
const prepareId = 'lk_subscription_booking_prepare_20260804';
const routerId = 'lk_subscription_booking_router_20260804';

// From the reviewed 147 disk graph ab2af12d. Reassess the exact preimages before any release.
const preimages = new Map([
  [prepareId, 'fb8ecb8deaef7b99ba7cf5a2501c2372d08081c439466c214a63fbd4593289b6'],
  [routerId, 'c8b5496ac20359720dddd1fa8710d2f58e17d338b895b6722ea343a8a277034f'],
]);

export function composeResidencyDayPrepare(before) {
  return residencyReplace(before, amount, amount + '\n'
    + '  ...(body.expectedResidency7291AmountMinor === undefined ? {} : { expectedResidency7291AmountMinor: body.expectedResidency7291AmountMinor }),');
}

export function composeResidencyDayRouter(before) {
  if (before.includes('function routeResidencyDayTournament(')) throw new Error('RESIDENCY_7291_ALREADY_COMPOSED');
  const withStart = residencyReplace(before, exercise, exercise
    + '\n  const residentDay = routeResidencyDayTournament(ctx, unwrapRecord(msg.payload));\n  if (residentDay) return residentDay;');
  return residencyReplace(withStart, result, source + '\n'
    + 'if (ctx.step === "residency_7291_checkout") return finishResidencyDayTournament(ctx);\n' + result);
}

export function composeResidencyDayTournament(graph) {
  if (!Array.isArray(graph) || new Set(graph.map(node => node.id)).size !== graph.length) {
    throw new Error('RESIDENCY_7291_GRAPH_INVALID');
  }
  const changes = [];
  const candidate = graph.map(node => {
    const prior = preimages.get(node.id);
    if (!prior) return node;
    if (node.type !== 'function' || hash(node.func) !== prior) throw new Error('RESIDENCY_7291_PREIMAGE_DRIFT:' + node.id);
    const func = node.id === prepareId ? composeResidencyDayPrepare(node.func) : composeResidencyDayRouter(node.func);
    new Function('msg', 'node', 'global', 'env', func);
    changes.push({ id: node.id, sourceSha256: prior, candidateSha256: hash(func) });
    return { ...node, func };
  });
  if (changes.length !== preimages.size) throw new Error('RESIDENCY_7291_NODE_MISSING');
  return { candidate, changes };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [workspaceArg, workspace, outputArg, output, extra] = process.argv.slice(2);
    if (workspaceArg !== '--workspace' || !workspace || outputArg !== '--output-dir' || !output || extra) {
      throw new Error('Usage: --workspace /private/live-workspace --output-dir /private/new-candidate');
    }
    const baseline = verifyWorkspace(workspace, { quiet: true });
    const target = assertHubOutputPath(output);
    const { candidate, changes } = composeResidencyDayTournament(baseline.source);
    mkdirSync(target, { mode: 0o700 });
    const report = { sourceSha256: baseline.sourceSha256, changes };
    writeFileSync(join(target, 'candidate.json'), JSON.stringify(candidate), { mode: 0o600, flag: 'wx' });
    writeFileSync(join(target, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    console.log(JSON.stringify(report));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
