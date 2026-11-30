import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { LK1_PLAN_RULES_KEY } from '../lib/lk1PlanRulesTransition.mjs';
import { RA_BOOST_PRODUCT_ID, RA_PRODUCT_ID, buildRaBoostPlanRulesTransition, composeRaBoostArtifacts, patchRaBoostRouter } from '../patch_live_lk1_ra_boost_parity.mjs';

const ordinary = {
  productId: RA_PRODUCT_ID, planKey: 'ra', enforceFrom: '2026-09-01', maxActiveBookings: 8,
  freeGameMinutesPerDay: 60, gameOverageDiscountPercent: 30,
  groupTrainingDiscountPercent: 50, tournamentDiscountPercent: 50,
};
const other = { ...ordinary, productId: 'de710557-1660-497e-bc50-01dab4076b2c', planKey: 'friendship' };
const expectedPrior = { formatVersion: 1, rules: [ordinary, other] };
const weekly = { ...ordinary, productId: RA_BOOST_PRODUCT_ID };

const runInitialize = (source, values) => new Function('global', source)({
  get: key => values.get(key), set: (key, value) => values.set(key, value),
});

test('weekly RA appends an exact installed RA rule and fails closed on another generation', () => {
  const { desired, initialize } = buildRaBoostPlanRulesTransition(expectedPrior);
  assert.deepEqual(desired.rules, [ordinary, other, weekly]);
  for (const prior of [undefined, expectedPrior, desired]) {
    const values = new Map([[LK1_PLAN_RULES_KEY, prior]]);
    runInitialize(initialize, values);
    assert.deepEqual(values.get(LK1_PLAN_RULES_KEY), desired);
  }
  const unknown = { ...expectedPrior, rules: [ordinary] };
  const values = new Map([[LK1_PLAN_RULES_KEY, unknown]]);
  assert.throws(() => runInitialize(initialize, values), /prior mismatch/);
  assert.equal(values.get(LK1_PLAN_RULES_KEY), unknown);
  assert.throws(() => buildRaBoostPlanRulesTransition(desired), /already present/);
  assert.throws(() => buildRaBoostPlanRulesTransition({ ...expectedPrior, rules: [{ ...ordinary, maxActiveBookings: 4 }] }));
});

test('weekly RA router patch refuses missing, duplicate and already changed anchors', () => {
  const body = `const pro = [
  "${RA_PRODUCT_ID}", // RA
];
const events = {
  "${RA_PRODUCT_ID}": Object.freeze(["group_training", "tournament"]),
};
const resolve = value => {
  const markers = [];
  const normalized = markers.map(normalizeMarker).filter(Boolean);
  return normalized;
};`;
  const next = patchRaBoostRouter(body);
  assert.ok(next.includes(`"${RA_BOOST_PRODUCT_ID}", // RA Boost`));
  assert.ok(next.includes(`"${RA_BOOST_PRODUCT_ID}": Object.freeze(["group_training", "tournament"])`));
  assert.throws(() => patchRaBoostRouter(next), /already present/);
  assert.throws(() => patchRaBoostRouter(body.replace(' // RA', '')), /Router anchor drift/);
  assert.throws(() => patchRaBoostRouter(`${body}\n${body}`), /Router anchor drift/);
});

const helperNames = ['isObj', 'toStr', 'normalizeId', 'normalizeMarker', 'PLAN_PRODUCT_IDS',
  'collectPlanMarkers', 'collectExactProductIds', 'resolvePlanKey', 'LK1_FREE_FIRST_EVENT_PRODUCTS',
  'LK1_FREE_FIRST_EVENT_DIRECTION_SCOPES', 'lk1FreeFirstEventCovers', 'PRO_TRAINING_DISCOUNT_PRODUCT_IDS',
  'isProTrainingDiscountRule'];

function routerHelpers(source) {
  const file = ts.createSourceFile('router.js', source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const declarations = [];
  function locate(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(file) === 'resolvePlanKey') {
      declarations.push(node);
    }
    node.forEachChild(locate);
  }
  locate(file);
  assert.equal(declarations.length, 1);
  const scope = declarations[0].parent.parent.parent;
  const helpers = new Map();
  for (const statement of scope.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const name = declaration.name.getText(file);
        if (helperNames.includes(name)) helpers.set(name, `const ${declaration.getText(file)};`);
      }
    } else if (ts.isFunctionDeclaration(statement) && helperNames.includes(statement.name?.getText(file))) {
      helpers.set(statement.name.getText(file), statement.getText(file));
    }
  }
  assert.equal(helpers.size, helperNames.length);
  return new Function(`${Array.from(helpers.values()).join('\n')}
    return { resolvePlanKey, lk1FreeFirstEventCovers, isProTrainingDiscountRule };`)();
}

const savedSource = process.env.LK1_RA_BOOST_REVIEWED_SOURCE;
test('reviewed 147 preimage, both writers and booking/preview product behaviour',
  { skip: savedSource ? false : 'requires the private reviewed 147 snapshot' }, () => {
    const raw = fs.readFileSync(savedSource);
    const saved = new Map(JSON.parse(raw).map(node => [node.id, node]));
    const { candidateBytes, changes, transition } = composeRaBoostArtifacts(raw);
    assert.throws(() => composeRaBoostArtifacts(Buffer.concat([raw, Buffer.from('\n')])), /preimage drift/);
    const candidate = new Map(JSON.parse(candidateBytes).map(node => [node.id, node]));
    const writerIds = changes.filter(change => change.fields.includes('initialize')).map(change => change.id);
    for (const order of [writerIds, [...writerIds].reverse()]) {
      const baseline = new Map();
      for (const id of order) runInitialize(saved.get(id).initialize, baseline);
      assert.deepEqual(baseline.get(LK1_PLAN_RULES_KEY), transition.expectedPrior);
      for (const start of [new Map(), new Map(baseline)]) {
        for (const id of order) runInitialize(candidate.get(id).initialize, start);
        assert.deepEqual(start, new Map(baseline).set(LK1_PLAN_RULES_KEY, transition.desired));
        assert.throws(() => runInitialize(saved.get(order[0]).initialize, start), /prior mismatch/);
      }
    }
    for (const { id } of changes) {
      const { resolvePlanKey, lk1FreeFirstEventCovers, isProTrainingDiscountRule } = routerHelpers(candidate.get(id).func);
      assert.equal(resolvePlanKey([{ productId: RA_PRODUCT_ID }]), 'ra');
      for (const identity of [{ productId: RA_BOOST_PRODUCT_ID }, { templateId: RA_BOOST_PRODUCT_ID },
        { product: { id: RA_BOOST_PRODUCT_ID } }]) {
        assert.equal(resolvePlanKey([{ ...identity, name: 'РАбуста' }]), 'ra');
      }
      assert.equal(resolvePlanKey([{ name: 'РАбуста', productId: other.productId }]), null);
      for (const [category, directionId, expected] of [
        ['group_training', 5278, true], ['tournament', 7291, true], ['group_training', 5502, false],
      ]) {
        assert.equal(lk1FreeFirstEventCovers(RA_PRODUCT_ID, category, directionId), expected);
        assert.equal(lk1FreeFirstEventCovers(RA_BOOST_PRODUCT_ID, category, directionId), expected);
      }
      assert.equal(isProTrainingDiscountRule(weekly), true);
    }
    // A release package refuses to verify without this receipt, so the payable evidence
    // travels with the candidate instead of living only in a CI log.
    const receiptPath = process.env.LK1_RA_BOOST_PARITY_RECEIPT;
    if (receiptPath) {
      const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
      fs.writeFileSync(receiptPath, JSON.stringify({
        schemaVersion: 1,
        reviewedSourceSha256: sha256(raw),
        candidateSha256: sha256(candidateBytes),
        writers: changes.length,
        planRule: true,
        priceRouter: true,
        checkedAt: new Date().toISOString(),
      }, null, 2) + '\n');
    }
  });
