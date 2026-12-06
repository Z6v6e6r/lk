#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RESIDENCY_PRODUCT_ID } from './lib/residencyBookingContext.mjs';
import { residencyReplace } from './lib/residencyBookingSources.mjs';
import { assertHubOutputPath } from './patch_live_lk1_hub.mjs';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';

export const ROUTER_ID = 'lk_subscription_booking_router_20260804';
export const FINALIZE_ID = 'lk_subscription_booking_finalize_20260804';
const FINALIZE_PREIMAGE = '8f6d6e257587d22ace606f2ee2fe03de957dee1f7f211f585335fcda72d2ef41';
export const ROUTER_PREIMAGE = '8842904e2976d700981506ab17e001b9a26bc8797fbfb5f0dced6262ca7ebf14';
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const helpers = fs.readFileSync(new URL('./nodered_residency_booking_nodes/create-admission.js', import.meta.url), 'utf8');
const residencyTargetAnchor = 'const residencyTarget = (ctx,exercise) =>';
const nativeCheck = `  if (malformedRestrictions || preflightAvailability.filterSplitEligibleSubscriptions(
    selected, new Set([String(target.typeId)]), new Set([String(target.directionId)]),
    target.studioId, ctx.subscriptionVisitCount, (to - from) / 60000, target.timeFrom.slice(0, 10),
  ).length !== 1) {`;
const discountCheck = `  const residencyCreate = residencyCreateProspective(ctx, target);
  const eligible = residencyCreate
    ? freshIdentityRow === subscription
      && collectExactProductIds(subscription).every(id => id === RESIDENCY_PRODUCT_ID)
    : !malformedRestrictions && preflightAvailability.filterSplitEligibleSubscriptions(
      selected, new Set([String(target.typeId)]), new Set([String(target.directionId)]),
      target.studioId, ctx.subscriptionVisitCount, (to - from) / 60000, target.timeFrom.slice(0, 10),
    ).length === 1;
  if (malformedRestrictions || !eligible) {`;

const continuationState = 'RESIDENCY_CREATE_REQUIRES_CUP_ADMISSION';
const handoff = `  if (residencyCreate && ctx.caller === "split_create_readonly_preflight") {
    // The existing CUP refresh persists an observation. Defer it to the bound
    // CREATE attempt so the advisory phase cannot write to Viva, CUP or Mongo.
    if (!ctx.lk1TariffProof) {
      ctx.step = "lk1_tariff_required";
      msg.statusCode = 200;
      msg.payload = { state: "LK1_TARIFF_REQUIRED", operationId: ctx.operationId };
      return emit(OUTPUT_FINAL);
    }
    ctx.step = "residency_create_requires_cup_admission";
    msg.statusCode = 200;
    msg.payload = { state: "${continuationState}", operationId: ctx.operationId };
    return emit(OUTPUT_FINAL);
  }
`;
const prospectiveEnd = '  // Adapt the explicit server target for the shared read-only rule evaluator.';
const finalizerAnchor = `  if (Number(msg.statusCode) === 200 && payload.state === "CREATE_PREFLIGHT_PASSED" && bound) {
    if (ctx.lk1ReadOnlyQuote) {`;
const finalizerHandoff = `  const residencyAdmission = payload.state === "${continuationState}"
    && ctx.step === "residency_create_requires_cup_admission" && ctx.managedAction === "CREATE_GAME"
    && payload.operationId === ctx.operationId && ctx.lk1CreatePayload && ctx.lk1TariffProof
    && String(ctx.lk1ProductIdentity?.productId || "").toLowerCase() === ${JSON.stringify(RESIDENCY_PRODUCT_ID)}
    && ctx.lk1ProductIdentity.subscriptionId === ctx.clientSubscriptionId
    && ctx.lk1ProductIdentity.actorClientId === ctx.actorClientId
    && ctx.lk1ProductIdentity.tenantKey === ctx.tenantKey;
  if (Number(msg.statusCode) === 200 && bound && (payload.state === "CREATE_PREFLIGHT_PASSED" || residencyAdmission)) {
    if (ctx.lk1ReadOnlyQuote || residencyAdmission) {`;

function composeRouter(source) {
  let body = residencyReplace(source, residencyTargetAnchor, `${helpers}\n${residencyTargetAnchor}`);
  body = residencyReplace(body, nativeCheck, discountCheck);
  return residencyReplace(body, prospectiveEnd, handoff + prospectiveEnd);
}

const targets = [
  { id: ROUTER_ID, preimage: ROUTER_PREIMAGE, compose: composeRouter },
  { id: FINALIZE_ID, preimage: FINALIZE_PREIMAGE, compose: source => residencyReplace(source, finalizerAnchor, finalizerHandoff) },
];

export function composeResidencyCreateAdmission(flow) {
  if (!Array.isArray(flow) || new Set(flow.map(node => node?.id)).size !== flow.length) {
    throw new Error('RESIDENCY_CREATE_GRAPH_INVALID');
  }
  const functions = new Map();
  const changes = targets.map(({ id, preimage, compose }) => {
    const node = flow.find(item => item?.id === id);
    if (node?.type !== 'function' || typeof node.func !== 'string' || sha256(node.func) !== preimage) {
      throw new Error(`RESIDENCY_CREATE_PREIMAGE_DRIFT:${id}`);
    }
    const body = compose(node.func);
    new Function('msg', 'node', 'global', 'env', body);
    functions.set(id, body);
    return { nodeId: id, previousSha256: preimage, candidateSha256: sha256(body) };
  });
  return {
    candidate: flow.map(node => functions.has(node.id) ? { ...node, func: functions.get(node.id) } : node),
    report: { changes },
  };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [workspaceArg, workspace, outputArg, output, ...rest] = process.argv.slice(2);
    if (workspaceArg !== '--workspace' || !workspace || outputArg !== '--output-dir' || !output || rest.length) {
      throw new Error('Usage: --workspace /private/live-workspace --output-dir /private/new-candidate');
    }
    const source = verifyWorkspace(workspace, { quiet: true });
    const destination = assertHubOutputPath(output);
    const { candidate, report } = composeResidencyCreateAdmission(source.source);
    fs.mkdirSync(destination, { mode: 0o700 });
    fs.writeFileSync(path.join(destination, 'candidate.json'), JSON.stringify(candidate), { mode: 0o600, flag: 'wx' });
    const evidence = { ...report, sourceSha256: source.sourceSha256 };
    fs.writeFileSync(path.join(destination, 'report.json'), JSON.stringify(evidence, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    console.log(JSON.stringify(evidence));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
