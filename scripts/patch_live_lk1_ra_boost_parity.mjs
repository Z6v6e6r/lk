#!/usr/bin/env node

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlanRulesTransition } from './lib/lk1PlanRulesTransition.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

export const RA_PRODUCT_ID = 'b91e14d1-fe6e-4d0b-be39-3e45ad86b759';
export const RA_BOOST_PRODUCT_ID = 'aa5f492e-17d1-4f02-be28-16dad1660f84';
export const RA_BOOST_SOURCE_SHA256 = 'f8a6e1d4732dabab8f4997dd281470b014e63636ad5234aeaa852d0ac153cd47';
const ROUTERS = [
  { id: 'lk_subscription_booking_router_20260804', func: '7e26409aad07c8470d5607fa61f91ff872222824fd07a08ee761dc07eaca85f1', writer: true },
  { id: '6cffa6278ef875e4', func: '13b4955e67b28da55632e3e49f64258565a46d845e232c26ac31ce0563bce9a6', writer: true },
  { id: 'lk_subscription_price_preview_20260908_router', func: '4f178d271e19a972bda9f61688dccd119055e169db7228afa9ead58c737b53b3', writer: false },
];
const INITIALIZER_SHA256 = '53f5c97669203638b7f89f604e5032d6c30de8c97e9aa21e5b48e1bafa6b2c8e';
const PLAN_START = 'const lk1PlanRulesKey = "subscriptions_lk1_plan_rules";';
const PLAN_END = 'const lk1StationExclusionsKey';
const PLAN_LITERAL = /^const lk1DesiredPlanRules = (.+);$/m;
const sha256 = value => createHash('sha256').update(value).digest('hex');

export function buildRaBoostPlanRulesTransition(expectedPrior) {
  const ordinary = expectedPrior?.rules?.find(rule => rule.productId === RA_PRODUCT_ID);
  assert.deepEqual(ordinary, {
    productId: RA_PRODUCT_ID, planKey: 'ra', enforceFrom: '2026-09-01', maxActiveBookings: 8,
    freeGameMinutesPerDay: 60, gameOverageDiscountPercent: 30,
    groupTrainingDiscountPercent: 50, tournamentDiscountPercent: 50,
  }, 'Installed RA rule differs from the weekly offer');
  assert.ok(!expectedPrior.rules.some(rule => rule.productId === RA_BOOST_PRODUCT_ID), 'Weekly rule already present');
  const desired = { ...expectedPrior, rules: [...expectedPrior.rules, { ...ordinary, productId: RA_BOOST_PRODUCT_ID }] };
  return buildPlanRulesTransition({ expectedPrior, desired, acceptEmptyPrior: true });
}

function replaceOnce(source, before, after) {
  assert.equal(source.split(before).length, 2, 'Router anchor drift');
  return source.replace(before, after);
}

export function patchRaBoostRouter(source) {
  assert.ok(!source.includes(RA_BOOST_PRODUCT_ID), 'Weekly router mapping already present');
  const pro = `  "${RA_PRODUCT_ID}", // RA\n`;
  const firstEvent = `  "${RA_PRODUCT_ID}": Object.freeze(["group_training", "tournament"]),\n`;
  const planFallback = '  const normalized = markers.map(normalizeMarker).filter(Boolean);\n';
  let next = replaceOnce(source, pro, `${pro}  "${RA_BOOST_PRODUCT_ID}", // RA Boost\n`);
  next = replaceOnce(next, firstEvent, firstEvent + firstEvent.replace(RA_PRODUCT_ID, RA_BOOST_PRODUCT_ID));
  next = replaceOnce(next, planFallback,
    `  if (markers.some((marker) => normalizeId(marker) === "${RA_BOOST_PRODUCT_ID}")\n`
    + `    || (Array.isArray(value) ? value : [value]).flatMap(collectExactProductIds).includes("${RA_BOOST_PRODUCT_ID}")) return "ra";\n`
    + planFallback);
  new Function('msg', 'node', 'env', 'global', next);
  return next;
}

export function composeRaBoostArtifacts(rawSource) {
  const liveBytes = Buffer.from(rawSource);
  assert.equal(sha256(liveBytes), RA_BOOST_SOURCE_SHA256, 'Live flow preimage drift');
  const flow = JSON.parse(liveBytes);
  const byId = new Map(flow.map(node => [node.id, node]));
  assert.equal(flow.length, 5825, 'Live graph node count drift');
  assert.equal(byId.size, flow.length, 'Duplicate node id');
  const writerIds = flow.filter(node => node.initialize?.includes(PLAN_START)).map(node => node.id).sort();
  assert.deepEqual(writerIds, ROUTERS.filter(router => router.writer).map(router => router.id).sort());
  const initialize = byId.get(ROUTERS[0].id).initialize;
  assert.equal(initialize.split(PLAN_START).length, 2, 'Plan start drift');
  assert.equal(initialize.split(PLAN_END).length, 2, 'Plan end drift');
  const start = initialize.indexOf(PLAN_START);
  const end = initialize.indexOf(PLAN_END, start);
  assert.ok(end > start, 'Plan region drift');
  const transition = buildRaBoostPlanRulesTransition(JSON.parse(initialize.slice(start, end).match(PLAN_LITERAL)[1]));
  const candidateInitialize = initialize.slice(0, start) + transition.initialize + initialize.slice(end);
  new Function('global', candidateInitialize);
  const changes = ROUTERS.map(({ id, func, writer }) => {
    const node = byId.get(id);
    const tab = byId.get(node?.z);
    assert.ok(node?.type === 'function' && node.d !== true && node.disabled !== true, 'Router must be enabled');
    assert.ok(tab?.type === 'tab' && tab.disabled !== true, 'Tab must be enabled');
    assert.equal(sha256(node.func), func, `${id} func preimage drift`);
    node.func = patchRaBoostRouter(node.func);
    if (writer) {
      assert.equal(sha256(node.initialize), INITIALIZER_SHA256, `${id} initialize preimage drift`);
      node.initialize = candidateInitialize;
    }
    return { id, fields: writer ? ['func', 'initialize'] : ['func'] };
  });
  const candidateBytes = Buffer.from(`${JSON.stringify(flow, null, 2)}\n`);
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'lk1-ra-boost-parity',
    allowedChanges: changes, allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract, transition, changes, candidateSha256: sha256(candidateBytes) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [source, outputDir, ...extra] = process.argv.slice(2);
  if (!source || !outputDir || extra.length || !path.isAbsolute(source) || !path.isAbsolute(outputDir)) {
    throw new Error('Usage: node scripts/patch_live_lk1_ra_boost_parity.mjs /absolute/source.flow.json /absolute/new-output-dir');
  }
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const output = path.join(fs.realpathSync(path.dirname(outputDir)), path.basename(outputDir));
  assert.ok(output !== repo && !output.startsWith(`${repo}${path.sep}`), 'Output must be outside repository');
  const { candidateBytes, contract, transition, changes, candidateSha256 } = composeRaBoostArtifacts(fs.readFileSync(source));
  fs.mkdirSync(output, { mode: 0o700 });
  for (const [name, content] of Object.entries({ 'candidate.flow.json': candidateBytes,
    'contract.json': `${JSON.stringify(contract, null, 2)}\n`,
    'plan-rules.json': `${JSON.stringify(transition.desired, null, 2)}\n` })) {
    fs.writeFileSync(path.join(output, name), content, { mode: 0o600, flag: 'wx' });
  }
  console.log(JSON.stringify({ sourceSha256: RA_BOOST_SOURCE_SHA256, candidateSha256, changes,
    rule: transition.desired.rules.at(-1), outputDir: output }));
}
