/**
 * The graph benefit audit must fail closed: a graph whose writers price the weekly pass
 * differently from the ordinary РА product, or which lacks the plan rule, cannot pass.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { auditGraphBenefits } from '../ra_boost/verify_graph_benefits.mjs';

const BOOST = 'aa5f492e-17d1-4f02-be28-16dad1660f84';
const RA = 'b91e14d1-fe6e-4d0b-be39-3e45ad86b759';
const OTHER = 'de710557-1660-497e-bc50-01dab4076b2c';

const writer = (boostPlan = 'ra') => `
const isObj = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const toStr = (value) => typeof value === 'string' ? value.trim() : '';
const normalizeId = (value) => toStr(value).toLowerCase();
const normalizeMarker = (value) => normalizeId(value);
const PLAN_PRODUCT_IDS = Object.freeze(['${RA}', '${BOOST}']);
const collectPlanMarkers = (value) => (Array.isArray(value) ? value : [value])
  .flatMap((item) => isObj(item) ? [item.productId, item.templateId, item.product && item.product.id] : [item])
  .filter(Boolean);
const collectExactProductIds = (value) => collectPlanMarkers(value).map(normalizeId);
const resolvePlanKey = (value) => {
  const markers = collectPlanMarkers(value).map(normalizeId);
  if (markers.includes('${RA}'.toLowerCase())) return 'ra';
  if (markers.includes('${BOOST}'.toLowerCase())) return '${boostPlan}';
  return null;
};
const LK1_FREE_FIRST_EVENT_PRODUCTS = Object.freeze(['${RA}']);
const LK1_FREE_FIRST_EVENT_DIRECTION_SCOPES = Object.freeze({ group_training: [5278], tournament: [7291] });
const lk1FreeFirstEventCovers = (productId, category, directionId) =>
  (productId === '${RA}' || productId === '${BOOST}')
  && (LK1_FREE_FIRST_EVENT_DIRECTION_SCOPES[category] || []).includes(directionId);
const PRO_TRAINING_DISCOUNT_PRODUCT_IDS = Object.freeze(['${RA}', '${BOOST}']);
const isProTrainingDiscountRule = (rule) => Boolean(rule) && rule.planKey === 'ra'
  && PRO_TRAINING_DISCOUNT_PRODUCT_IDS.includes(rule.productId);
`;

const initializer = `const KEY = 'lk1PlanRules'; global.set(KEY, { formatVersion: 1, rules: [
  { productId: '${RA}', planKey: 'ra' }, { productId: '${BOOST}', planKey: 'ra' } ] });`;

const flow = ({ func = writer(), init = initializer } = {}) => [
  { id: 'writer', name: 'writer', type: 'function', func },
  ...(init ? [{ id: 'init', type: 'function', initialize: init }] : []),
];

test('a graph whose writers treat the weekly pass exactly like РА passes', () => {
  const report = auditGraphBenefits(flow());
  assert.equal(report.ok, true, JSON.stringify(report.problems));
  assert.equal(report.planRule, 'present');
  assert.equal(report.nodes.length, 1);
  assert.ok(report.nodes[0].checks.every((check) => check.pass));
});

test('a different plan, a missing plan rule or no writer fails the audit', () => {
  const wrongPlan = auditGraphBenefits(flow({ func: writer('friendship') }));
  assert.equal(wrongPlan.ok, false);
  assert.ok(wrongPlan.problems.includes('WRITER_PARITY_FAILED'));

  const noRule = auditGraphBenefits(flow({ init: null }));
  assert.equal(noRule.ok, false);
  assert.ok(noRule.problems.includes('PLAN_RULE_NO_INITIALIZER'));

  const absent = auditGraphBenefits(flow({ init: `const KEY = 'lk1PlanRules'; global.set(KEY, { rules: [] });` }));
  assert.equal(absent.planRule, 'absent');
  assert.ok(absent.problems.includes('PLAN_RULE_ABSENT'));

  const empty = auditGraphBenefits([]);
  assert.equal(empty.ok, false);
  assert.ok(empty.problems.includes('NO_WRITERS'));
});

test('an incomplete helper set is refused instead of half-checked', () => {
  const truncated = writer().replace(/^const isProTrainingDiscountRule[\s\S]*$/m, '');
  const report = auditGraphBenefits(flow({ func: truncated }));
  assert.equal(report.ok, false);
  assert.match(report.nodes[0].problems[0], /HELPERS_INCOMPLETE:.*isProTrainingDiscountRule/);
});

test('an unrelated product never resolves to РА', () => {
  const report = auditGraphBenefits(flow());
  const checks = report.nodes[0].checks;
  const foreign = checks.find((check) => check.label === 'plan:foreign');
  assert.deepEqual(foreign, {
    label: 'plan:foreign', boostValue: null, ordinaryValue: null, expected: null, pass: true,
  });
  assert.equal(OTHER.length, 36);
});
