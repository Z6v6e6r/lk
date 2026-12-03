#!/usr/bin/env node

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

export const ORBIT_PRODUCT_ID = '0812fb95-970a-43ad-8475-eb3c1f48f5dd';
export const ORBIT_STUDIOS = Object.freeze([
  '0ee051b1-53e2-443f-941c-9168e7b22245',
  '1ea77cbf-bc36-49a1-96d6-f35c216a409b',
  '3b52e87f-33bb-436b-a1e3-19a3b62b4ed2',
  '588b6151-f4f5-47d9-9449-80edf8cbc748',
  'b44f9ebe-8f2d-47d0-abc5-7fdafaabc86f',
]);
const RA_PRODUCT_ID = 'b91e14d1-fe6e-4d0b-be39-3e45ad86b759';
export const ORBIT_SOURCE_SHA256 = '339b1cb39b9245d984a2c0ba57c766aaa2b39dbdc3b4649bfd832d33d263f03c';
const ORBIT_NODE_COUNT = 5868;
const SHA256 = value => createHash('sha256').update(value).digest('hex');

function replaceOnce(source, before, after) {
  assert.equal(source.split(before).length, 2, 'Orbit source anchor drift: ' + before.slice(0, 100));
  return source.replace(before, () => after);
}

/** Install the same gate in each writer and in the canonical preview closure. */
export function patchOrbitPlanResolver(source) {
  const freeze = 'const LK1_PLAN_RULES_FROM = "2026-09-01";';
  const evidence = '  const evidence = { productId, productIdSource: source, extraProductIds };';
  const lookup = '  const rule = configured.rules.get(productId);';
  const excluded = '  if (planStation.value === true) {';
  const legacy = '  const legacy = purchaseDate < enforceFrom;';
  let next = replaceOnce(source, freeze, freeze + `
const LK1_ORBIT_PRODUCT_ID = ${JSON.stringify(ORBIT_PRODUCT_ID)};
const LK1_ORBIT_STUDIO_IDS = Object.freeze(${JSON.stringify(ORBIT_STUDIOS)});
const LK1_ORBIT_RA_PRODUCT_ID = ${JSON.stringify(RA_PRODUCT_ID)};`);
  next = replaceOnce(next, evidence, evidence + `
  const orbit = productId === LK1_ORBIT_PRODUCT_ID;
  if (extraProductIds.includes(LK1_ORBIT_PRODUCT_ID) || (orbit && extraProductIds.length > 1)) {
    return { matched: true, code: "LK1_ORBIT_IDENTITY_UNRESOLVED", ...evidence };
  }
  if (orbit && !LK1_ORBIT_STUDIO_IDS.includes(lk1StationCandidate(stationId))) {
    return { matched: true, code: "LK1_ORBIT_STATION_UNAVAILABLE", ...evidence };
  }`);
  next = replaceOnce(next, lookup, `  // Inherit the current RA values, keeping Orbit's UUID and usage separate.
  const orbitBase = orbit ? configured.rules.get(LK1_ORBIT_RA_PRODUCT_ID) : null;
  if (orbit && !orbitBase) return { matched: true, code: "LK1_PRODUCT_RULE_OFF", ...evidence };
  const rule = orbitBase ? { ...orbitBase, productId, planKey: "orbit" } : configured.rules.get(productId);`);
  next = replaceOnce(next, excluded, excluded + `
    if (orbit) return { matched: true, code: "LK1_ORBIT_STATION_UNAVAILABLE", ...evidence };`);
  return replaceOnce(next, legacy, legacy + `
  if (orbit && legacy) return { matched: true, code: "LK1_PRODUCT_RULE_OFF", ...evidence };`);
}

export function patchOrbitBooking(source) {
  let next = patchOrbitPlanResolver(source);
  const quote = 'const lk1Quote = (ctx, exercise, owned) => {';
  const config = '  const configured = lk1Config(owned, exercise?.studio?.id || exercise?.studioId || null);';
  const select = 'const selectedOwned = findOwnedSubscriptions(exercise, ctx.clientSubscriptionId);';
  next = replaceOnce(next, quote, `const lk1OrbitExerciseRefusal = (ctx, exercise, selected) => {
  const identity = lk1ResolveProductIdentity(null, selected);
  const bound = identityBound(ctx) ? lk1ProductCandidate(ctx.lk1ProductIdentity.productId) : null;
  if (identity.productId !== LK1_ORBIT_PRODUCT_ID
    && !identity.extraProductIds.includes(LK1_ORBIT_PRODUCT_ID) && bound !== LK1_ORBIT_PRODUCT_ID) return null;
  if (identity.extraProductIds.length > 1 || (identity.productId !== null && identity.productId !== LK1_ORBIT_PRODUCT_ID)
    || (bound !== null && bound !== LK1_ORBIT_PRODUCT_ID)) return "LK1_ORBIT_IDENTITY_UNRESOLVED";
  const studioIds = [exercise?.studio?.id, exercise?.studioId].filter(id => id !== undefined && id !== null)
    .map(lk1StationCandidate);
  if (!studioIds.length || new Set(studioIds).size !== 1 || !LK1_ORBIT_STUDIO_IDS.includes(studioIds[0])) {
    return "LK1_ORBIT_STATION_UNAVAILABLE";
  }
  if (managedExternalEventTypeId(exercise) !== "viva:direction:4588:type:1613" || exercise.maxClientsCount !== 4) {
    return "LK1_ORBIT_EVENT_UNAVAILABLE";
  }
  return null;
};
${quote}`);
  next = replaceOnce(next, config, `  const orbitRefusal = lk1OrbitExerciseRefusal(ctx, exercise, owned);
  if (orbitRefusal) return { code: orbitRefusal };
${config}`);
  return replaceOnce(next, select, select + `
const orbitRefusal = lk1OrbitExerciseRefusal(ctx, exercise, selectedOwned);
if (orbitRefusal) {
  return finishError(ctx, 409, "«Орбита» действует на открытые игры на четверых на станциях абонемента.", { code: orbitRefusal });
}`);
}

export function patchOrbitPreview(source) {
  let next = patchOrbitPlanResolver(source);
  const originalResolution = `    ctx.metadata[id] = row;
    const configured = previewRule([{ ...ctx.subscriptions[id], productId: row.productId.toLowerCase() }],
      ctx.target.stationId);
    if (configured.code) return stop(previewRuleCode(configured));`;
  return replaceOnce(next, originalResolution, `    const configured = previewRule([{ ...ctx.subscriptions[id], productId: row.productId.toLowerCase() }],
      ctx.target.stationId);
    if (configured.code === 'LK1_ORBIT_STATION_UNAVAILABLE') {
      ctx.instanceErrors[id] = configured.code;
      continue;
    }
    if (configured.code) return stop(previewRuleCode(configured));
    if (configured.planKey === 'orbit') {
      const exercise = ctx.exercise;
      if (exercise) {
        const studioIds = [exercise.studio?.id, exercise.studioId].filter(value => value != null)
          .map(canonical.normalizeId);
        if (!studioIds.length || studioIds.some(value => value !== canonical.normalizeId(ctx.target.stationId))) {
          ctx.instanceErrors[id] = 'LK1_ORBIT_STATION_UNAVAILABLE';
          continue;
        }
      }
      if (eventRoute || ctx.target.shareCount !== 4 || (exercise && (
        exercise.maxClientsCount !== 4 || canonical.managedExternalEventTypeId(exercise) !== 'viva:direction:4588:type:1613'
      ))) {
        ctx.instanceErrors[id] = 'LK1_ORBIT_EVENT_UNAVAILABLE';
        continue;
      }
    }
    ctx.metadata[id] = row;`);
}

export function patchOrbitSplit(source) {
  const preflight = '    roomId: ctx.roomId,\n    studioId: ctx.studioId,';
  return replaceOnce(source, preflight, preflight + '\n    maxClientsCount: ctx.maxClientsCount,');
}

// Include both the established and current booking tabs, plus the active preview.
const TARGETS = [
  ['lk_subscription_booking_router_20260804', '3cc9084d248b071214701a4ee7011ffe34895f479d9ac04959a1c1e25dc51765', patchOrbitBooking],
  ['6cffa6278ef875e4', 'a851c94742d7282a83b175ca4e1518589297b82d56445ba74143325a7ec0eaee', patchOrbitBooking],
  ['lk_subscription_price_preview_20260908_router', '3351a43c0fa18e2ad1a6971e697228b6b8854d7bbd195e1379cc78d297e5c2a0', patchOrbitPreview],
  ['8f7bd5b482fe9763', '3ae07c4d384cefb089c0ce03abf9c47ab55542f4a67fb2277e662da54f27dd1e', patchOrbitSplit],
  ['b1f68bfaf1112167', '36f0671c98188b71b772415c99c5fb8451bc0d315d7893958888e60ca9cc3cc4', patchOrbitSplit],
];

export function composeOrbitFlow(rawSource) {
  const liveBytes = Buffer.from(rawSource);
  assert.equal(SHA256(liveBytes), ORBIT_SOURCE_SHA256, 'Orbit graph preimage drift');
  const graph = JSON.parse(liveBytes);
  const byId = new Map(graph.map(node => [node.id, node]));
  assert.equal(graph.length, ORBIT_NODE_COUNT);
  assert.equal(byId.size, ORBIT_NODE_COUNT);
  const changes = TARGETS.map(([id, expected, patch]) => {
    const node = byId.get(id);
    const tab = byId.get(node?.z);
    assert.ok(node?.type === 'function' && node.d !== true && node.disabled !== true, 'Orbit node disabled: ' + id);
    assert.ok(tab?.type === 'tab' && tab.disabled !== true, 'Orbit tab disabled: ' + id);
    assert.equal(SHA256(node.func), expected, 'Orbit function preimage drift: ' + id);
    node.func = patch(node.func);
    new Function('msg', 'node', 'env', 'global', 'flow', 'context', node.func);
    return { id, fields: ['func'] };
  });
  const candidateBytes = Buffer.from(JSON.stringify(graph, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'lk1-orbit-subscription',
    allowedChanges: changes, allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract, changes };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [source, outputDir, ...extra] = process.argv.slice(2);
  if (!source || !outputDir || extra.length || !path.isAbsolute(source) || !path.isAbsolute(outputDir)) {
    throw new Error('Usage: node scripts/patch_live_lk1_orbit.mjs /absolute/source.flow.json /absolute/new-output-dir');
  }
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const output = path.join(fs.realpathSync(path.dirname(outputDir)), path.basename(outputDir));
  assert.ok(output !== repo && !output.startsWith(repo + path.sep), 'Output must be outside repository');
  const { candidateBytes, contract, changes } = composeOrbitFlow(fs.readFileSync(source));
  fs.mkdirSync(output, { mode: 0o700 });
  fs.writeFileSync(path.join(output, 'candidate.flow.json'), candidateBytes, { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(path.join(output, 'contract.json'), JSON.stringify(contract, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify({ sourceSha256: ORBIT_SOURCE_SHA256, candidateSha256: SHA256(candidateBytes), changes }));
}
