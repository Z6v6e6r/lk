#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { ORBIT_PRODUCT_ID } from './patch_live_lk1_orbit.mjs';
import { orbitBenefitSource, patchOrbitVisitRecovery } from './patch_live_lk1_orbit_v7.mjs';
import { orbitVivaScope, orbitVisitOffered } from './lib/lk1OrbitViva.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const game = 'viva:direction:4588:type:1613';
function replaceOnce(source, before, after) {
  assert.equal(source.split(before).length, 2, 'Orbit source drift: ' + before.slice(0, 90));
  return source.replace(before, () => after);
}

function previewScope(source) {
  // Remember the server mapping even when this particular quote is denied.
  const scope = "    if (configured.code === 'LK1_ORBIT_STATION_UNAVAILABLE') {";
  source = replaceOnce(source, scope, `    if (eventRoute && row.productId.toLowerCase() === LK1_ORBIT_V7_PRODUCT_ID) {
      (ctx.orbitInstanceIds ??= []).push(id);
    }
${scope}`);
  const quote = "    ...(eventRoute ? { kind: eventRoute.kind, exerciseId: ctx.exerciseId,";
  source = replaceOnce(source, quote, quote + `
      ...(ctx.orbitInstanceIds?.includes(subscriptionId) ? { appliedSubscriptionProductId: LK1_ORBIT_V7_PRODUCT_ID } : {}),`);
  const guard = `      if (eventRoute || ctx.target.shareCount !== 4 || (exercise && (
        exercise.maxClientsCount !== 4 || canonical.managedExternalEventTypeId(exercise) !== '${game}'
      ))) {
        ctx.instanceErrors[id] = 'LK1_ORBIT_EVENT_UNAVAILABLE';`;
  let next = replaceOnce(source, guard, `      const resolved = exercise || { directionId: 4588, typeId: 1613,
        studioId: ctx.target.stationId, maxClientsCount: ctx.target.shareCount };
      const key = canonical.managedExternalEventTypeId(resolved);
      const refusal = eventRoute && !exercise || !eventRoute && (ctx.target.shareCount !== 4 || key !== '${game}')
        ? 'LK1_ORBIT_EVENT_UNAVAILABLE'
        : orbitVivaScope(ctx.subscriptions[id], id, resolved, eventRoute?.category || 'open_game',
          key, ctx.target.stationId);
      if (refusal) {
        ctx.instanceErrors[id] = refusal;`);
  // NEW is a first-use state. Discover only an explicitly identified Orbit
  // actually offered on this event, then require the normal metadata match.
  const active = "      if (row.status === 'ACTIVE') return true;";
  next = replaceOnce(next, active, active + `
      if (row.status === 'NEW' && row.activationDate == null && row.expirationDate == null
        && orbitVisitOffered(ctx.exercise, row.subscriptionId)) {
        const ids = canonical.collectExactProductIds(row);
        if (ids.length && ids.every(value => value === LK1_ORBIT_V7_PRODUCT_ID)) return true;
      }`);
  const validity = `    if (live.status !== 'ACTIVE' || activation === null || expiry === null || activation > Date.now()
      || activation > targetStart || expiry < Date.now() || expiry < targetStart + ctx.target.durationMinutes * 60000 - 1
      || live.holdUntil || live.frozenUntil || live.isFrozen === true) {`;
  next = replaceOnce(next, validity, `    const orbitFirstUse = configured.rule.productId === LK1_ORBIT_V7_PRODUCT_ID
      && live.status === 'NEW' && live.activationDate == null && live.expirationDate == null
      && orbitVisitOffered(exercise, id) && Number.isSafeInteger(live.visitsLeft) && live.visitsLeft > 0;
    if ((!orbitFirstUse && (live.status !== 'ACTIVE' || activation === null || expiry === null || activation > Date.now()
      || activation > targetStart || expiry < Date.now() || expiry < targetStart + ctx.target.durationMinutes * 60000 - 1))
      || live.holdUntil || live.frozenUntil || live.isFrozen === true) {`);
  const target = '          directionId: previewDirectionId(canonical, exercise),';
  next = replaceOnce(next, target, target + `
          ...(configured.rule.productId === LK1_ORBIT_V7_PRODUCT_ID
            ? { orbitVisitOffered: orbitVisitOffered(exercise, id), orbitHasVisits: live.visitsLeft > 0 } : {}),`);
  const unavailable = '    if (LIMIT_DECISION_BLOCKERS.includes(code))';
  next = replaceOnce(next, unavailable, `    if (code === 'LK1_ORBIT_EVENT_UNAVAILABLE') quote(ctx.currentId, 'UNAVAILABLE', null, 0, 0, code);
    else if (LIMIT_DECISION_BLOCKERS.includes(code))`);
  return next;
}

function writerScope(source) {
  let next = patchOrbitVisitRecovery(source);
  const guard = `  if (managedExternalEventTypeId(exercise) !== "${game}" || exercise.maxClientsCount !== 4) {
    return "LK1_ORBIT_EVENT_UNAVAILABLE";
  }
  return null;`;
  next = replaceOnce(next, guard, `  const category = resolveCategory(exercise);
  const key = managedExternalEventTypeId(exercise);
  if (category === "open_game" && key !== "${game}") return "LK1_ORBIT_EVENT_UNAVAILABLE";
  if (bound !== LK1_ORBIT_PRODUCT_ID) return "LK1_ORBIT_IDENTITY_UNRESOLVED";
  const check = row => orbitVivaScope(row, ctx.clientSubscriptionId, exercise, category, key, studioIds[0]);
  const refusal = check(ctx.lk1ProductIdentity.subscription);
  const fresh = lk1DiscountOwned(ctx, exercise);
  return refusal || (fresh.length ? check(fresh[0]) : null);`);
  next = replaceOnce(next, '«Орбита» действует на открытые игры на четверых на станциях абонемента.',
    'Эта запись недоступна по «Орбите». Проверьте станцию и условия абонемента.');
  // The target is part of the existing operation fingerprint. Re-reading the
  // exercise and the owned row before dispatch must yield the same proof.
  const target = '    directionId: exerciseDirectionId(exercise),';
  next = replaceOnce(next, target, target + `
    ...(configured.rule.productId === LK1_ORBIT_PRODUCT_ID && resolveCategory(exercise) !== "open_game"
      ? { orbitVisitOffered: orbitVisitOffered(exercise, ctx.clientSubscriptionId),
        orbitHasVisits: ctx.lk1ProductIdentity.subscription.visitsLeft > 0 } : {}),`);
  const expected = '  if (expectedGroup !== undefined || expectedTournament !== undefined) {';
  next = replaceOnce(next, expected, `  if (ctx.lk1.rule.productId === LK1_ORBIT_PRODUCT_ID && ctx.lk1.target.category !== "GAME"
    && expectedGroup === undefined && expectedTournament === undefined && decision.benefit.finalPriceMinor > 0) {
    return finishError(ctx, 409, "Подтвердите стоимость записи по «Орбите».", {
      code: ctx.lk1.target.category === "TOURNAMENT" ? "TOURNAMENT_DISCOUNT_QUOTE_CHANGED" : "GROUP_DISCOUNT_QUOTE_CHANGED"
    });
  }
${expected}`);
  return next;
}

export function patchOrbitVivaRouter(source, preview = false) {
  assert.equal(source.split(`const LK1_ORBIT_PRODUCT_ID = "${ORBIT_PRODUCT_ID}";`).length, 2);
  const dayFallback = '    if (category !== "open_game") continue;';
  const next = replaceOnce(source, dayFallback, `    if (ctx.lk1.rule.productId === LK1_ORBIT_V7_PRODUCT_ID
      && ["group_training", "tournament"].includes(category)
      && String(booking.paymentType || booking.paymentMethod || "").toUpperCase() !== "SUBSCRIPTION") {
      return lk1Stop(ctx, "LK1_ALLOWANCE_BINDING_INVALID");
    }
${dayFallback}`);
  return `const LK1_ORBIT_V7_PRODUCT_ID = "${ORBIT_PRODUCT_ID}";\n${orbitVisitOffered}\n${orbitVivaScope}\n`
    + (preview ? previewScope(next) : writerScope(next));
}

export function patchOrbitVivaEvaluator(source) {
  const branch = '  if (category === "GAME") {';
  return replaceOnce(source, branch, `  const orbitEvent = input.lk1ProductBinding?.policyProductId === "${ORBIT_PRODUCT_ID}"
    && category !== "GAME";
  if (orbitEvent) {
    if (!["GROUP_TRAINING", "TOURNAMENT"].includes(category)
      || typeof target?.orbitVisitOffered !== "boolean" || !target.stationId
      || !Number.isSafeInteger(usage?.subscriptionVisitsLeft) || usage.subscriptionVisitsLeft < 0
      || target.orbitHasVisits !== (usage.subscriptionVisitsLeft > 0)
      || !Number.isSafeInteger(target.directionId) || target.directionId < 1
      || typeof target.externalEventTypeId !== "string"
      || !target.externalEventTypeId.startsWith("viva:direction:" + target.directionId + ":type:")
      || !/^viva:direction:[1-9]\\d*:type:[1-9]\\d*$/.test(target.externalEventTypeId)) {
      block("LK1_ORBIT_EVENT_UNAVAILABLE", "Не подтверждены условия записи по «Орбите»");
      return { selectedRule: null, surchargeMinor: 0, category };
    }
${orbitBenefitSource()}
    // The existing SERVICE return contract can only recover this partial
    // charge shape. Do not promise another shape until its inverse is supported.
    if (freeMinutes > 0 && (!target.orbitVisitOffered
      || paidOverageMinutes > 0 && (freeMinutes > 60 || percentage !== 50))) {
      block("LK1_ORBIT_EVENT_UNAVAILABLE", "Viva не подтвердила списание посещения");
      return { selectedRule: null, surchargeMinor: 0, category };
    }
  } else if (category === "GAME") {`);
}

const reviewed = [
  ['lk_subscription_booking_router_20260804', 'ab6330e9266b66bb7129cedc0f6a63ddfb60d757c3ad2b94db17490fc73b6f6d', patchOrbitVivaRouter],
  ['6cffa6278ef875e4', '607d7f8a759cf16f2d47ab101ef20e5decd96400c8c23ba144c74acb8d57137d', patchOrbitVivaRouter],
  ['lk_subscription_price_preview_20260908_router', '5542505992858c27981a79f6cd2956f626de3d42a507467dccc072b64a23a5b8', body => patchOrbitVivaRouter(body, true)],
  ['lk_subscription_managed_policy_20260820', 'c107e606f1dde647e82e53473e87ed7cd5fc6a85a2228ce5ba0396454f5a04d7', patchOrbitVivaEvaluator],
  ['34e66e06d53503bb', 'cf9acd3aaed8c9407af5db9985097ffb62cdb2a69350ea0e4c81d115384993b4', patchOrbitVivaEvaluator],
  ['lk_subscription_price_preview_20260908_evaluate', '18792a4454163f47c3eb78c2ea3f3e3ddda988332e17e29d65b5df984b3ee2de', patchOrbitVivaEvaluator],
];

export function composeOrbitVivaFlow(liveBytes) {
  const flow = JSON.parse(liveBytes);
  const byId = new Map(flow.map(node => [node.id, node]));
  assert.equal(byId.size, flow.length);
  const changes = reviewed.map(([id, expected, patch]) => {
    const node = byId.get(id);
    const tab = byId.get(node?.z);
    assert.ok(node?.type === 'function' && node.d !== true && node.disabled !== true, 'Inactive node ' + id);
    assert.ok(tab?.type === 'tab' && tab.disabled !== true, 'Inactive tab ' + id);
    assert.equal(sha(node.func), expected, 'Orbit preimage drift: ' + id);
    node.func = patch(node.func);
    new Function('msg', 'node', 'env', 'global', 'flow', 'context', node.func);
    return { id, fields: ['func'] };
  });
  // Preserve native order and compact disk representation for the worker pin.
  const candidateBytes = Buffer.from(JSON.stringify(flow));
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'lk1-orbit-viva-booking',
    allowedChanges: changes, allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract, changes };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [source, outputDir, ...extra] = process.argv.slice(2);
  if (!source || !outputDir || extra.length || !path.isAbsolute(source) || !path.isAbsolute(outputDir)) {
    throw Error('Usage: node --experimental-strip-types scripts/patch_live_lk1_orbit_viva.mjs /absolute/live-flow.json /absolute/new-output-dir');
  }
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const output = path.join(fs.realpathSync(path.dirname(outputDir)), path.basename(outputDir));
  assert.ok(output !== repo && !output.startsWith(repo + path.sep), 'Output must be outside repository');
  const { candidateBytes, contract, changes } = composeOrbitVivaFlow(fs.readFileSync(source));
  fs.mkdirSync(output, { mode: 0o700 });
  fs.writeFileSync(path.join(output, 'candidate.flow.json'), candidateBytes, { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(path.join(output, 'contract.json'), JSON.stringify(contract, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify({ changedNodes: changes.map(change => change.id), candidateSha256: sha(candidateBytes) }));
}
