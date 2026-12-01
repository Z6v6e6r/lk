import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import {
  composeR3ResidencyTournamentScope, patchResidencyTournamentScope, residencyScopeGraphPreimage,
} from '../patch_r3_residency_tournament_scope.mjs';
import { RESIDENCY_PRODUCT_ID, RESIDENCY_BOOKING_COMPATIBILITY, RESIDENCY_TOURNAMENT_COMPATIBILITY, validateResidencyBookingContext } from '../lib/residencyBookingContext.mjs';
import { patchResidencyTournamentContext } from '../patch_live_friendship_special_residency_preview.mjs';
import { residencyFixture } from './fixtures/residency-booking-context.mjs';

const now = Date.parse('2026-12-01T13:30:00Z');
const b = 'viva:direction:7291:type:839';
const fpr = ['viva:direction:5278:type:839', 'viva:direction:5280:type:1013'];
const foreign = 'viva:direction:5279:type:839';
const action = 'BOOK_TOURNAMENT';
const canonical = value => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const sha = value => createHash('sha256').update(value).digest('hex');

function evidence(selectors, version = 3, historical = false, effectiveOffset = 0) {
  const value = residencyFixture({ now, tournaments: selectors !== null });
  const { policy, instance } = value.context;
  policy.policyVersion = instance.policyVersion = version;
  policy.effectiveAt = new Date(Date.parse(value.purchasedAt) + effectiveOffset).toISOString();
  if (selectors !== null) policy.benefitRules.find(rule => rule.category === 'TOURNAMENT').externalEventTypeIds = selectors;
  value.context.policyDigest = 'sha256:' + sha(JSON.stringify(canonical(policy)));
  if (historical) {
    value.existingFprBenefit = {
      schemaVersion: 1, subscriptionInstanceId: value.context.subscriptionInstanceId,
      sourcePublicationId: value.context.evidence.publicationId, sourcePolicyDigest: value.context.policyDigest,
      publicationId: 'publication:historical-fpr-fixture', policyVersion: 3, policyDigest: 'sha256:' + 'f'.repeat(64),
      mappingId: value.context.evidence.mappingId, dictionaryRevision: 'dictionary:fixture',
      effectiveAt: new Date(now - 3600000).toISOString(), ruleId: 'rule:fpr',
      externalEventTypeIds: fpr, durationMinutes: [60, 90, 120], percentage: 50,
    };
  }
  return value;
}

function target(externalEventTypeId) {
  return { resolutionSource: 'SERVER', category: 'TOURNAMENT', stationId: 'station:fixture',
    externalEventTypeId, durationMinutes: 60, startsAt: new Date(now + 3600000).toISOString() };
}

function checkScope(validate) {
  const run = (selectors, selected, version = 3, historical = false, effectiveOffset = 0) =>
    validate(evidence(selectors, version, historical, effectiveOffset), 'instance:fixture', now,
      selected ? target(selected) : null, selected ? action : null);
  for (const [selectors, selected] of [[[b], b], [fpr, fpr[0]], [[...fpr].reverse(), fpr[1]]]) {
    assert.equal(run(selectors, selected).rule.tournamentDiscountPercent, 50);
  }
  for (const [selectors, selected] of [
    [[b, ...fpr], b], [[b, fpr[0]], b], [[foreign], foreign], [[b, b], b], [[b], fpr[0]],
    [fpr, b], [null, null], [[], b], [[fpr[1]], fpr[1]],
  ]) assert.throws(() => run(selectors, selected), /RESIDENCY_BOOKING_CONTEXT_INVALID/);
  for (const version of [1, 2, 4]) {
    assert.throws(() => run([b], b, version), /RESIDENCY_BOOKING_CONTEXT_INVALID/);
  }
  assert.throws(() => run([b], b, 3, false, 1), /RESIDENCY_BOOKING_CONTEXT_INVALID/);
  assert.equal(run([b], b, 3, false, -1).rule.tournamentDiscountPercent, 50);
  assert.throws(() => run([b, ...fpr], null, 2), /RESIDENCY_BOOKING_CONTEXT_INVALID/);
  assert.equal(run([fpr[1]], fpr[1], 2).rule.tournamentDiscountPercent, 50);
  assert.equal(run(null, null, 2).rule.tournamentDiscountPercent, 0);
  assert.throws(() => run(null, fpr[0], 2), /RESIDENCY_BOOKING_CONTEXT_INVALID/);
  assert.throws(() => run([b], fpr[0], 3, true), /RESIDENCY_BOOKING_CONTEXT_INVALID/);
}

test('standalone residency validator accepts exact B and FPR and rejects ambiguous or foreign selectors', () => {
  checkScope(validateResidencyBookingContext);
});

test('both embedded consumer shapes are patched once and drift is rejected', () => {
  const anchor = "    const tournament=rules.find(r=>r.category==='TOURNAMENT');\n";
  const fprOnly = "    if (p.policyVersion===3 && (!tournament || !same(tournament.externalEventTypeIds,residencyFprEventTypes))) fail();\n";
  for (const oldGuard of ['', fprOnly]) {
    const source = 'function validateResidencyBookingContext() {\n' + anchor + oldGuard + '}\n';
    const patched = patchResidencyTournamentScope(source, Boolean(oldGuard));
    assert.match(patched, /tournament && !residencyTournamentScope/);
    assert.ok(patched.includes('instant(p.effectiveAt),instant(value.purchasedAt)'));
    assert.ok(!patched.includes(fprOnly));
  }
  assert.throws(() => patchResidencyTournamentScope(anchor, false), /anchor drift/);
  assert.throws(() => composeR3ResidencyTournamentScope('[]'), /preimage drift/);
});

test('both generated scope guards apply the cutoff inside embedded validators', () => {
  const current = validateResidencyBookingContext.toString();
  const guard = current.indexOf('    if ((p.policyVersion===3 && !tournament)');
  const compatibility = current.indexOf('    const expectedCompatibility=', guard);
  assert.ok(guard >= 0 && compatibility > guard);
  const bindings = { RESIDENCY_PRODUCT_ID, RESIDENCY_BOOKING_COMPATIBILITY, RESIDENCY_TOURNAMENT_COMPATIBILITY };
  const declarations = Object.entries(bindings).map(([name, value]) => `const ${name} = ${JSON.stringify(value)};`);
  for (const oldGuard of ['', "    if (p.policyVersion===3 && (!tournament || !same(tournament.externalEventTypeIds,residencyFprEventTypes))) fail();\n"]) {
    const source = declarations.join('\n') + '\n' + current.slice(0, guard) + oldGuard + current.slice(compatibility);
    checkScope(embeddedValidators(patchResidencyTournamentScope(source, Boolean(oldGuard))).booking);
  }
});

test('legacy Friendship patch embeds a working tournament validator and its scope predicate', () => {
  const previous = `const RESIDENCY_PRODUCT_ID = ${JSON.stringify(RESIDENCY_PRODUCT_ID)};
    const RESIDENCY_BOOKING_COMPATIBILITY = ${JSON.stringify(RESIDENCY_BOOKING_COMPATIBILITY)};
    function validateResidencyBookingContext() {}`;
  const validate = new Function(patchResidencyTournamentContext(previous) + '\nreturn validateResidencyBookingContext;')();
  checkScope(validate);
});

function embeddedValidators(source) {
  const parsed = ts.createSourceFile('function-node.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const validators = [];
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'validateResidencyBookingContext') validators.push(node);
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  assert.equal(validators.length, 1);
  const declarations = validators[0].parent.statements.filter(statement => {
    if (ts.isFunctionDeclaration(statement)) {
      return /^(validateResidency(Booking|Quote)Context|residency(TournamentScope|FprBindingValid|ExistingFprBinding))$/
        .test(statement.name?.text ?? '');
    }
    return ts.isVariableStatement(statement) && statement.declarationList.declarations.some(declaration =>
      /^(RESIDENCY_(PRODUCT_ID|BOOKING_COMPATIBILITY|TOURNAMENT_COMPATIBILITY)|residency(FprEventTypes|FprDurations|ProofId|Digest|Instant)|exactResidency(Fields|List)|fprBindingFields)$/
        .test(declaration.name.getText(parsed)));
  });
  return new Function(declarations.map(statement => statement.getText(parsed)).join('\n')
    + '\nreturn { booking: validateResidencyBookingContext, quote: '
    + 'typeof validateResidencyQuoteContext === "function" ? validateResidencyQuoteContext : null };')();
}

test('exact private graph changes only the six embedded consumers and executes their real validators', {
  skip: !process.env.R3_E1_PRIVATE_PREIMAGE,
}, () => {
  const bytes = readFileSync(process.env.R3_E1_PRIVATE_PREIMAGE);
  assert.equal(sha(bytes), residencyScopeGraphPreimage);
  const { result, changes, sha256 } = composeR3ResidencyTournamentScope(bytes);
  const previous = JSON.parse(bytes);
  const next = JSON.parse(result);
  assert.equal(changes.length, 6);
  assert.equal(next.length, previous.length);
  const changedIds = changes.map(change => change.id);
  for (const [index, node] of next.entries()) {
    if (changedIds.includes(node.id)) {
      assert.deepEqual({ ...node, func: previous[index].func }, previous[index]);
      const { booking, quote } = embeddedValidators(node.func);
      checkScope(booking);
      if (quote) {
        checkScope(quote);
        const historical = evidence(null, 2, true);
        assert.equal(quote(historical, 'instance:fixture', now, target(fpr[0]), action).rule.tournamentDiscountPercent, 50);
        assert.throws(() => quote(historical, 'instance:fixture', now, target(b), action),
          /RESIDENCY_BOOKING_CONTEXT_INVALID/);
      }
    } else assert.deepEqual(node, previous[index]);
  }
  console.log(JSON.stringify({ sha256, nodeCount: next.length, validatedConsumers: changedIds }));
});
