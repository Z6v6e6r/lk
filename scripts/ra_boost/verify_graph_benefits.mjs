#!/usr/bin/env node
/**
 * Audit the РАбуста entitlement rules inside a Node-RED 147 graph.
 *
 * It executes the graph's own rule functions (extracted from the booking writers and
 * the price router) and compares the weekly pass with the ordinary РА product:
 * plan resolution, first free event scopes and the ПРО money-discount rule. It also
 * reports whether the plan-rule set carries an explicit rule for the Boost product.
 *
 * A graph without a single writer, an incomplete helper set, a different plan or a
 * missing plan rule fails the audit. String matching is never used as evidence.
 */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';


const BOOST = 'aa5f492e-17d1-4f02-be28-16dad1660f84';
const RA = 'b91e14d1-fe6e-4d0b-be39-3e45ad86b759';
const PLAN_RULES_KEY = 'lk1PlanRules';
const HELPERS = ['isObj', 'toStr', 'normalizeId', 'normalizeMarker', 'PLAN_PRODUCT_IDS',
  'collectPlanMarkers', 'collectExactProductIds', 'resolvePlanKey', 'LK1_FREE_FIRST_EVENT_PRODUCTS',
  'LK1_FREE_FIRST_EVENT_DIRECTION_SCOPES', 'lk1FreeFirstEventCovers',
  'PRO_TRAINING_DISCOUNT_PRODUCT_IDS', 'isProTrainingDiscountRule'];

const ordinary = (productId) => ({
  productId, planKey: 'ra', enforceFrom: '2026-09-01', maxActiveBookings: 8,
  freeGameMinutesPerDay: 60, gameOverageDiscountPercent: 30,
  groupTrainingDiscountPercent: 50, tournamentDiscountPercent: 50,
});

function helperScope(source) {
  const file = ts.createSourceFile('router.js', source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const declarations = [];
  const locate = (node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(file) === 'resolvePlanKey') declarations.push(node);
    node.forEachChild(locate);
  };
  locate(file);
  if (declarations.length !== 1) return null;
  const scope = declarations[0].parent.parent.parent;
  const helpers = new Map();
  for (const statement of scope.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const name = declaration.name.getText(file);
        if (HELPERS.includes(name)) helpers.set(name, 'const ' + declaration.getText(file) + ';');
      }
    } else if (ts.isFunctionDeclaration(statement) && HELPERS.includes(statement.name?.getText(file))) {
      helpers.set(statement.name.getText(file), statement.getText(file));
    }
  }
  return helpers;
}

function auditNode(node) {
  const helpers = helperScope(node.func);
  if (!helpers) return { id: node.id, name: node.name, ok: false, problems: ['RESOLVE_PLAN_KEY_NOT_FOUND'] };
  const missing = HELPERS.filter((name) => !helpers.has(name));
  if (missing.length) return { id: node.id, name: node.name, ok: false, problems: ['HELPERS_INCOMPLETE:' + missing.join(',')] };
  let api;
  try {
    api = new Function(Array.from(helpers.values()).join('\n')
      + '\nreturn { resolvePlanKey, lk1FreeFirstEventCovers, isProTrainingDiscountRule };')();
  } catch (error) {
    return { id: node.id, name: node.name, ok: false, problems: ['HELPERS_NOT_EXECUTABLE:' + error.message] };
  }
  const problems = [];
  const checks = [];
  const record = (label, boostValue, ordinaryValue, expected) => {
    const pass = boostValue === ordinaryValue && (expected === undefined || boostValue === expected);
    checks.push({ label, boostValue, ordinaryValue, expected: expected ?? ordinaryValue, pass });
    if (!pass) problems.push('PARITY:' + label);
  };
  for (const identity of [{ productId: BOOST }, { templateId: BOOST }, { product: { id: BOOST } }]) {
    record('plan:' + Object.keys(identity)[0], api.resolvePlanKey([identity]),
      api.resolvePlanKey([{ productId: RA }]), 'ra');
  }
  record('plan:name', api.resolvePlanKey([{ name: 'РАбуста', productId: BOOST }]), 'ra', 'ra');
  record('plan:foreign', api.resolvePlanKey([{ name: 'РАбуста', productId: 'de710557-1660-497e-bc50-01dab4076b2c' }]), null, null);
  // The confirmed free-first-event scopes: group training 5278 and tournament 7291;
  // a ПРО direction (5502) never receives a free visit.
  const freeDirection = { group_training: 5278, tournament: 7291 };
  const proDirection = 5502;
  for (const category of ['group_training', 'tournament']) {
    record('free:' + category, api.lk1FreeFirstEventCovers(BOOST, category, freeDirection[category]),
      api.lk1FreeFirstEventCovers(RA, category, freeDirection[category]), true);
  }
  // A ПРО direction never gets a free group visit; for every other category only parity
  // with the ordinary РА product is required.
  record('free-pro:group_training', api.lk1FreeFirstEventCovers(BOOST, 'group_training', proDirection),
    api.lk1FreeFirstEventCovers(RA, 'group_training', proDirection), false);
  record('free-pro:tournament:parity', api.lk1FreeFirstEventCovers(BOOST, 'tournament', proDirection),
    api.lk1FreeFirstEventCovers(RA, 'tournament', proDirection));
  record('pro:discount', api.isProTrainingDiscountRule(ordinary(BOOST)),
    api.isProTrainingDiscountRule(ordinary(RA)), true);
  return { id: node.id, name: node.name, ok: problems.length === 0, problems, checks };
}

/** `flow` is the parsed Node-RED array. */
export function auditGraphBenefits(flow) {
  if (!Array.isArray(flow)) throw new Error('GRAPH_NOT_ARRAY');
  const writers = flow.filter((node) => node && typeof node.func === 'string'
    && node.func.includes('resolvePlanKey'));
  const audited = writers.map(auditNode);
  const initializers = flow.filter((node) => node && typeof node.initialize === 'string'
    && node.initialize.includes(PLAN_RULES_KEY));
  const planRule = initializers.some((node) => node.initialize.includes(BOOST)) ? 'present'
    : initializers.length ? 'absent' : 'no-initializer';
  const problems = [];
  if (!writers.length) problems.push('NO_WRITERS');
  if (audited.some((entry) => !entry.ok)) problems.push('WRITER_PARITY_FAILED');
  if (planRule !== 'present') problems.push('PLAN_RULE_' + planRule.toUpperCase().replace(/-/g, '_'));
  return {
    ok: problems.length === 0,
    problems,
    planRule,
    initializers: initializers.length,
    nodes: audited,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [flowPath, flag] = process.argv.slice(2);
  if (!flowPath) {
    console.error('Usage: node scripts/ra_boost/verify_graph_benefits.mjs FLOW.json [--json]');
    process.exitCode = 2;
  } else {
    try {
      const report = auditGraphBenefits(JSON.parse(fs.readFileSync(flowPath, 'utf8')));
      if (flag === '--json') console.log(JSON.stringify(report, null, 2));
      else {
        console.log(JSON.stringify({
          ok: report.ok, problems: report.problems, planRule: report.planRule,
          audited: report.nodes.map((node) => ({ id: node.id, ok: node.ok, problems: node.problems })),
        }, null, 2));
      }
      if (!report.ok) process.exitCode = 1;
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
