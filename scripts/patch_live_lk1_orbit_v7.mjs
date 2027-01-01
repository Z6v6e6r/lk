#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ORBIT_V7_EVENT_TYPES } from '../src/consts/orbitEventScope.ts';
import { ORBIT_PRODUCT_ID } from '../src/consts/subscriptionProductIds.ts';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const gameType = 'viva:direction:4588:type:1613';
const eventKeys = Object.fromEntries(Object.entries(ORBIT_V7_EVENT_TYPES).map(([category, pairs]) => [
  category, pairs.map(([direction, type]) => `viva:direction:${direction}:type:${type}`),
]));

function replaceOnce(source, before, after) {
  assert.equal(source.split(before).length, 2, 'Orbit v7 source anchor drift: ' + before.slice(0, 100));
  return source.replace(before, () => after);
}

export function patchOrbitV7Router(source, preview) {
  assert.equal(source.split(`const LK1_ORBIT_PRODUCT_ID = "${ORBIT_PRODUCT_ID}";`).length, 2, 'Orbit product binding drift');
  // The preview has both a canonical helper closure and an outer request router.
  // Keep the new policy helpers available to both without moving the canonical binding.
  let next = `const LK1_ORBIT_V7_PRODUCT_ID = "${ORBIT_PRODUCT_ID}";
const lk1OrbitV7Enabled = () => typeof env !== "undefined" && env.get("LK1_ORBIT_V7_TERMS") === "true";
const lk1OrbitV7EventKeys = Object.freeze(${JSON.stringify(eventKeys)});
const lk1OrbitV7Allows = (category, eventType) =>
  Object.hasOwn(lk1OrbitV7EventKeys, category) && lk1OrbitV7EventKeys[category].includes(eventType);
` + source;
  const binding = '      ownedProductId: ctx.lk1.rule.productId, clientSubscriptionId: ctx.clientSubscriptionId';
  next = replaceOnce(next, binding, binding + `,
      ...(ctx.lk1.rule.productId === LK1_ORBIT_V7_PRODUCT_ID && lk1OrbitV7Enabled() ? { orbitV7: true } : {})`);
  // A same-instance provider-only event must prove subscription payment. The existing
  // daily visit counter already counts those rows and suppresses another free visit.
  const dayFallback = '    if (category !== "open_game") continue;';
  next = replaceOnce(next, dayFallback, `    if (ctx.lk1.rule.productId === LK1_ORBIT_V7_PRODUCT_ID && lk1OrbitV7Enabled()
      && ["group_training", "tournament"].includes(category)
      && String(booking.paymentType || booking.paymentMethod || "").toUpperCase() !== "SUBSCRIPTION") {
      return lk1Stop(ctx, "LK1_ALLOWANCE_BINDING_INVALID");
    }
${dayFallback}`);
  if (preview) {
    const guard = `      if (eventRoute || ctx.target.shareCount !== 4 || (exercise && (
        exercise.maxClientsCount !== 4 || canonical.managedExternalEventTypeId(exercise) !== '${gameType}'
      ))) {`;
    return replaceOnce(next, guard, `      const orbitEventAllowed = eventRoute
        ? lk1OrbitV7Enabled() && exercise && lk1OrbitV7Allows(
          eventCategory === 'GROUP_TRAINING' ? 'group_training' : 'tournament',
          canonical.managedExternalEventTypeId(exercise))
        : ctx.target.shareCount === 4 && (!exercise || (
          exercise.maxClientsCount === 4 && canonical.managedExternalEventTypeId(exercise) === '${gameType}'
        ));
      if (!orbitEventAllowed) {`);
  }
  next = patchOrbitVisitRecovery(next);
  const guard = `  if (managedExternalEventTypeId(exercise) !== "${gameType}" || exercise.maxClientsCount !== 4) {`;
  next = replaceOnce(next, guard, `  const eventType = managedExternalEventTypeId(exercise);
  const orbitCategory = resolveCategory(exercise);
  const orbitEventAllowed = orbitCategory === "open_game"
    ? eventType === "${gameType}" && exercise.maxClientsCount === 4
    : lk1OrbitV7Enabled() && lk1OrbitV7Allows(orbitCategory, eventType);
  if (!orbitEventAllowed) {`);
  return replaceOnce(next,
    '«Орбита» действует на открытые игры на четверых на станциях абонемента.',
    'Эта запись не входит в условия «Орбиты» для выбранной станции.');
}

export function patchOrbitVisitRecovery(source) {
  const sourceProof = fs.readFileSync(new URL('./lib/lk1UnpaidBookingCancellation.mjs', import.meta.url), 'utf8');
  const sections = sourceProof.split(/^\/\/ (?:BEGIN|END) Orbit visit-return contract.*$/m);
  assert.equal(sections.length, 3, 'Orbit visit-return contract drift');
  let next = sections[1].replace(/^export /gm, '') + source;
  const releaseCheck = '  if (!released && ' + (source.includes('!lk1PreDispatchReleaseId(owner) && !lk1SeatReleasedOperation(owner)')
    ? '!lk1PreDispatchReleaseId(owner) && ' : '') + '!lk1SeatReleasedOperation(owner) && !lk1ReconciledVerified(ctx, owner)) {';
  next = replaceOnce(next, releaseCheck,
    releaseCheck.replace('!released', '!released && !lk1OrbitVisitReturnVerified(owner)'));
  const rejoin = 'lk1FreeReturnedOperation(operation) || lk1SeatReleasedOperation(operation) || lk1LegacyVerified(ctx, operation)';
  next = replaceOnce(next, rejoin, rejoin + ' || lk1OrbitVisitReturnVerified(operation)');
  const predecessor = 'previous.lk1.freeCancellationReturn?.jobKey || previous.lk1.seatRelease?.jobKey';
  next = replaceOnce(next, predecessor, predecessor
    + ' || (lk1OrbitVisitReturnVerified(previous) ? "orbit-visit-return:" + previous.lk1.orbitVisitReturn.transactionId : null)');
  const gate = `  return lk1Find(ctx, 'lk1_free_cancel_booking_gate', { kind: 'LK1_FREE_CANCEL_JOB_V1',
    tenantKey: ctx.tenantKey, clientSubscriptionId: normalizeId(ctx.clientSubscriptionId),
    phase: { $in: lk1FreePending } });`;
  next = replaceOnce(next, gate, `  return lk1Find(ctx, 'lk1_free_cancel_booking_gate', {
    tenantKey: ctx.tenantKey, clientSubscriptionId: normalizeId(ctx.clientSubscriptionId),
    $or: [{ kind: 'LK1_FREE_CANCEL_JOB_V1', phase: { $in: lk1FreePending } },
      { 'lk1.rule.productId': LK1_ORBIT_V7_PRODUCT_ID, phase: 'ORBIT_VISIT_RETURN_ACTIVE' }],
  });`);
  return next;
}

export function patchOrbitV7Evaluator(source) {
  const branch = '  if (category === "GAME") {';
  return replaceOnce(source, branch, `  const orbitV7 = input.lk1ProductBinding?.orbitV7 === true
    && input.lk1ProductBinding?.policyProductId === "${ORBIT_PRODUCT_ID}";
  if (orbitV7) {
    if (rule.maxActiveBookings !== 8 || rule.freeGameMinutesPerDay !== 60
      || rule.gameOverageDiscountPercent !== 30 || rule.groupTrainingDiscountPercent !== 50
      || rule.tournamentDiscountPercent !== 50) {
      block("LK1_POLICY_INVALID", "Параметры правила Орбиты не совпадают с условиями v7");
      return { selectedRule: null, surchargeMinor: 0, category };
    }
    const coveredTypes = ${JSON.stringify({ GAME: eventKeys.open_game, GROUP_TRAINING: eventKeys.group_training, TOURNAMENT: eventKeys.tournament })};
    if (!Object.hasOwn(coveredTypes, category) || !coveredTypes[category].includes(target?.externalEventTypeId)) {
      block("EVENT_NOT_INCLUDED", "Формат записи не входит в условия Орбиты");
      return { selectedRule: null, surchargeMinor: 0, category };
    }
${orbitBenefitSource()}
  } else if (category === "GAME") {`);
}

export function orbitBenefitSource() {
  return `    const used = usage?.usedOrReservedFreeMinutesToday;
    const day = moscowLocalDate(target?.startsAt);
    if (!Number.isSafeInteger(used) || used < 0 || !day || usage?.dailyBucketLocalDate !== day) {
      block("USAGE_SNAPSHOT_BUCKET_MISMATCH", "Бесплатные минуты на дату записи не подтверждены");
      return { selectedRule: null, surchargeMinor: 0, category };
    }
    if (!productBound || !duration) return { selectedRule: null, surchargeMinor: 0, category };
    const visitsLeft = usage?.subscriptionVisitsLeft;
    const freeMinutes = !aboveActiveLimit && Number.isSafeInteger(visitsLeft) && visitsLeft > 0
      ? Math.min(duration, Math.max(0, rule.freeGameMinutesPerDay - used)) : 0;
    const paidOverageMinutes = duration - freeMinutes;
    const percentage = category === "GAME" ? rule.gameOverageDiscountPercent
      : category === "GROUP_TRAINING" ? rule.groupTrainingDiscountPercent : rule.tournamentDiscountPercent;
    decision.gameMinutes = { localDate: day, usedOrReservedFreeMinutesToday: used,
      freeMinutes, paidOverageMinutes, discountPercent: percentage };
    decision.subscriptionVisitCount = freeMinutes > 0 ? 1 : 0;
    const ruleId = "lk1-orbit-" + category.toLowerCase();
    if (paidOverageMinutes === 0) selectedRule = { ruleId, kind: "FREE_ENTITLEMENT" };
    else if (freeMinutes === 0) selectedRule = { ruleId, kind: "PERCENT_DISCOUNT", percentage };
    else selectedRule = { ruleId, kind: "PARTIAL_PRICE_PERCENT_DISCOUNT",
      partialPrice: { numerator: paidOverageMinutes, denominator: duration }, percentage };`;
}

const reviewed = {
  lk_subscription_booking_router_20260804: ['8842904e2976d700981506ab17e001b9a26bc8797fbfb5f0dced6262ca7ebf14', patchOrbitV7Router],
  '6cffa6278ef875e4': ['c1b5747d0c76ef23c67b9b4ce10f7e7e57c85abe355c3517a96a2092d0902c09', patchOrbitV7Router],
  lk_subscription_price_preview_20260908_router: ['5b856785e094f8ffc9512db7097c367b6a4fc4442129cf4a7e8ae5d8408f52f5', body => patchOrbitV7Router(body, true)],
  lk_subscription_managed_policy_20260820: ['422b1bddf984ae6c73ce3a06947cae6c1acf84f0ffefdf4276acd9c3bd1051f0', patchOrbitV7Evaluator],
  '34e66e06d53503bb': ['869d7d8e630884fb14b9371f6754591ff13c5939ae624020338d0993fe2bb617', patchOrbitV7Evaluator],
  lk_subscription_price_preview_20260908_evaluate: ['3e030794d6428eab202ec0472b8116f266f736581527a28e56e4b5beef71fa0e', patchOrbitV7Evaluator],
};

export function composeOrbitV7Flow(liveBytes) {
  const flow = JSON.parse(liveBytes);
  assert.ok(Array.isArray(flow));
  const byId = new Map(flow.map(node => [node.id, node]));
  assert.equal(byId.size, flow.length, 'Duplicate node id');
  const changes = Object.entries(reviewed).map(([id, [expected, patch]]) => {
    const node = byId.get(id);
    const tab = byId.get(node?.z);
    assert.ok(node?.type === 'function' && node.d !== true && node.disabled !== true, 'Inactive Orbit node: ' + id);
    assert.ok(tab?.type === 'tab' && tab.disabled !== true, 'Inactive Orbit tab: ' + id);
    assert.equal(sha(node.func), expected, 'Orbit v7 preimage drift: ' + id);
    node.func = patch(node.func);
    new Function('msg', 'node', 'env', 'global', 'flow', 'context', node.func);
    return { id, fields: ['func'] };
  });
  const candidateBytes = Buffer.from(JSON.stringify(flow, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'lk1-orbit-v7-benefits',
    allowedChanges: changes, allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract, changes };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [source, outputDir, ...extra] = process.argv.slice(2);
  if (!source || !outputDir || extra.length || !path.isAbsolute(source) || !path.isAbsolute(outputDir)) {
    throw Error('Usage: node --experimental-strip-types scripts/patch_live_lk1_orbit_v7.mjs /absolute/live-flow.json /absolute/new-output-dir');
  }
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const output = path.join(fs.realpathSync(path.dirname(outputDir)), path.basename(outputDir));
  assert.ok(output !== repo && !output.startsWith(repo + path.sep), 'Output must be outside repository');
  const { candidateBytes, contract, changes } = composeOrbitV7Flow(fs.readFileSync(source));
  fs.mkdirSync(output, { mode: 0o700 });
  fs.writeFileSync(path.join(output, 'candidate.flow.json'), candidateBytes, { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(path.join(output, 'contract.json'), JSON.stringify(contract, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify({ changedNodes: changes.map(change => change.id), candidateSha256: sha(candidateBytes) }));
}
