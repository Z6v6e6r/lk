// Preparation only: preserve the historical canonical router and patch exactly
// two installed function bodies. No imports, deployments or provider writes.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

export const CAPACITY_SOURCE_SHA256 = 'c09fe8f7bdc6fcf57cf40058fd0997e7c88f02f67e0d9e919310b4d37cb3719a';
export const CAPACITY_TARGETS = Object.freeze({
  router: { id: 'lk_subscription_booking_router_20260804', outputs: 10,
    sha256: '140dae51830e59506a9e8a44b94d2e6dfae851bdb8ce18597cc1760e6b43252d' },
  finalizer: { id: 'lk_subscription_booking_finalize_20260804', outputs: 2,
    sha256: '6823d7cc7d17b58ef5de70df818af60d5843a77cad05e10693d2abcd89eb4147' },
});
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
export function isBoundCapacity(ctx, status, body) {
  return status === 409 && body?.code === "TOURNAMENT_FULL" && body.schemaVersion === 1
    && Object.keys(body).sort().join(",") === "actorClientId,clientSubscriptionId,code,exerciseId,requestOperationId,schemaVersion"
    && ctx.caller === "http" && ctx.action === "book" && ctx.category === "tournament"
    && ctx.operationKey && ctx.operationId && ctx.actorClientId && ctx.exerciseId && ctx.clientSubscriptionId
    && body.actorClientId === ctx.actorClientId && body.exerciseId === ctx.exerciseId
    && body.requestOperationId === ctx.operationId && body.clientSubscriptionId === ctx.clientSubscriptionId
    && !ctx.tournamentAdmission && !ctx.tournamentDispatchGranted && !ctx.tournamentAbortRecovery
    && !ctx.upstreamAttemptedAt && !ctx.precreatedEntitlementReserved;
}

export function capacityReply(ctx, code, finishError) {
  if (code !== "TOURNAMENT_FULL" || ctx.step !== "tournament_admission_guard_read"
    || ctx.tournamentAdmission || ctx.tournamentDispatchGranted || ctx.tournamentAbortRecovery
    || ctx.caller !== "http" || ctx.action !== "book") return null;
  ctx.admissionFullProof = JSON.stringify([ctx.operationKey, ctx.operationId, ctx.tenantKey,
    ctx.actorClientId, ctx.clientSubscriptionId, ctx.exerciseId, ctx.lk1?.fingerprint]);
  return finishError(ctx, 409, "Нет свободных мест", { code: "CAPACITY_FULL" });
}

export function capacityFinal(ctx, status, payload) {
  return status === 409 && ctx?.step === "tournament_admission_guard_read"
    && ctx.caller === "http" && ctx.action === "book" && !ctx.tournamentAdmission
    && !ctx.tournamentDispatchGranted && !ctx.tournamentAbortRecovery && !ctx.upstreamAttemptedAt
    && ctx.tournamentAdmissionRefusalCode === "TOURNAMENT_FULL"
    && payload.details?.code === "CAPACITY_FULL" && payload.error === "Нет свободных мест"
    && ctx.admissionFullProof === JSON.stringify([ctx.operationKey, ctx.operationId, ctx.tenantKey,
      ctx.actorClientId, ctx.clientSubscriptionId, ctx.exerciseId, ctx.lk1?.fingerprint]);
}

function patch(source, name) {
  const put = (anchor, replacement) => {
    if (source.split(anchor).length !== 2) throw Error('Missing or repeated admission anchor: ' + anchor.slice(0, 60));
    source = source.replace(anchor, () => replacement);
  };
  if (name === 'router') {
    const guard = '    if (![403, 409].includes(msg.statusCode) || !["LEVEL_NOT_ALLOWED"';
    put(guard, `    const capacityDenied = (${isBoundCapacity})(ctx, msg.statusCode, body);
    if (!capacityDenied && (![403, 409].includes(msg.statusCode) || !["LEVEL_NOT_ALLOWED"`);
    put('"GENDER_NOT_ALLOWED"].includes(body?.code)) return tournamentAdmissionPending(ctx);',
      '"GENDER_NOT_ALLOWED"].includes(body?.code))) return tournamentAdmissionPending(ctx);');
    const unused = 'state: "PREPARED", upstreamAttemptedAt: { $exists: false }, ...tournamentAdmissionUnused,';
    put(unused, unused + `
      ...(capacityDenied ? { category: "tournament", ...Object.fromEntries(lk1PreDispatchEffectFields.flatMap(key =>
        [[key, { $exists: false }], ["lk1." + key, { $exists: false }]])) } : {}),`);
    const effect = '&& row.upstreamAttemptedAt === undefined && tournamentAdmissionHasNoEffect(row);';
    put(effect, `&& (row.failure.admissionCode !== "TOURNAMENT_FULL" || (row.category === "tournament"
      && lk1PreDispatchEffectFields.every(key => row[key] === undefined && row.lk1?.[key] === undefined)))
  ${effect}`);
    // A later explicit submission may use a successor only after a verified terminal predecessor.
    put('&& tournamentAdmissionGenderCode(row.failure.admissionCode)',
      '&& (tournamentAdmissionGenderCode(row.failure.admissionCode) || (row.failure.admissionCode === "TOURNAMENT_FULL" && lk1PreDispatchEffectFields.every(key => row[key] === undefined && row.lk1?.[key] === undefined)))');
    const replay = '  ctx.tournamentAdmissionRefusalCode = row.failure.admissionCode;';
    put(replay, replay + `
  if (row.failure.admissionCode === "TOURNAMENT_FULL" && tournamentAdmissionGenderRefused(row)) {
    ctx.capacityReplay = true;
    ctx.category = row.category;
    ctx.managedAction = "BOOK_TOURNAMENT";
  }`);
    put('&& tournamentAdmissionGenderCode(code)) {',
      '&& (tournamentAdmissionGenderCode(code) || (ctx.capacityReplay === true && code === "TOURNAMENT_FULL"))) {');
    const decline = '  const code = ctx.tournamentAdmissionRefusalCode;';
    put(decline, decline + `
  const capacityResult = !ctx.capacityReplay && (${capacityReply})(ctx, code, finishError);
  if (capacityResult) return capacityResult;`);
  } else {
    const anchor = 'if (responseStatus === 409 && ctx?.step === "tournament_admission_guard_read"';
    put(anchor, `if ((${capacityFinal})(ctx, responseStatus, payload)) {
  const key = "lkTournamentParticipantEpochV1";
  const epochs = global.get(key) || {};
  epochs[ctx.exerciseId] = Math.max(0, Number(epochs[ctx.exerciseId]) || 0) + 1;
  global.set(key, epochs);
  return [null, msg];
}
${anchor}`);
  }
  new Function('msg', 'global', 'node', 'flow', 'env', source);
  return source;
}

export function composeAdmissionArtifacts(liveBytes, options = {}) {
  const expected = options.expectedSourceSha256 ?? CAPACITY_SOURCE_SHA256;
  if (hash(liveBytes) !== expected) throw new Error('Capacity whole-flow preimage drift');
  const flow = JSON.parse(liveBytes);
  if (!Array.isArray(flow) || flow.some(n => !n || typeof n.id !== 'string')
    || new Set(flow.map(n => n.id)).size !== flow.length) throw new Error('Invalid flow identity');
  const targets = options.targets ?? CAPACITY_TARGETS;
  for (const [name, target] of Object.entries(targets)) {
    const node = flow.find(n => n.id === target.id);
    if (node?.type !== 'function' || node.d === true || node.disabled === true
      || node.outputs !== target.outputs || node.wires?.length !== node.outputs
      || typeof node.func !== 'string' || hash(node.func) !== target.sha256) throw new Error(`Capacity ${name} preimage drift`);
    node.func = patch(node.func, name);
  }
  const candidateBytes = Buffer.from(`${JSON.stringify(flow, null, 2)}\n`);
  const contract = buildExactGraphContract({ liveBytes, candidateBytes,
    deploymentId: 'tournament-admission-full',
    allowedChanges: Object.values(targets).map(t => ({ id: t.id, fields: ['func'] })),
    allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract, sourceSha256: hash(liveBytes), candidateSha256: hash(candidateBytes),
    nodeCount: flow.length, changedNodeCount: 2, addedNodeCount: 0 };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 6 || args[0] !== '--workspace' || args[2] !== '--output' || args[4] !== '--contract') {
    throw new Error('Usage: --workspace ABS_PRIVATE_LIVE_WORKSPACE --output ABS_NEW_CANDIDATE --contract ABS_NEW_CONTRACT');
  }
  const { verifyWorkspace } = await import('./verify_nodered_source_origin.mjs');
  const verified = verifyWorkspace(args[1], { quiet: true });
  const outputs = [args[3], args[5]];
  const repo = fs.realpathSync(new URL('..', import.meta.url));
  for (const file of outputs) {
    if (!path.isAbsolute(file) || path.resolve(file) !== file || fs.existsSync(file)
      || fs.lstatSync(path.dirname(file)).isSymbolicLink()
      || fs.realpathSync(path.dirname(file)) !== path.dirname(file)
      || file.startsWith(`${repo}/`) || file.startsWith(`${verified.workspace}/`)
      || (fs.statSync(path.dirname(file)).mode & 0o777) !== 0o700) throw new Error('New private external output required');
  }
  if (outputs[0] === outputs[1]) throw new Error('Distinct outputs required');
  const bytes = fs.readFileSync(verified.sourcePath);
  if (hash(bytes) !== verified.sourceSha256) throw new Error('Verified source changed');
  const built = composeAdmissionArtifacts(bytes);
  fs.writeFileSync(outputs[0], built.candidateBytes, { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(outputs[1], `${JSON.stringify(built.contract, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ sourceSha256: built.sourceSha256, candidateSha256: built.candidateSha256,
    changedNodeCount: 2, addedNodeCount: 0, deploymentPerformed: false }));
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main().catch(error => {
  console.error(error.message); process.exitCode = 1;
});
