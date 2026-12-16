// Closed launch on 147. No provider, database or deployment calls.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { buildPlanRulesTransition } from './lib/lk1PlanRulesTransition.mjs';
import { buildExactGraphContract, sha256, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

export const product = '906e163f-52c3-442d-9054-6466fe2f4d34';
export const studio = '1ea77cbf-bc36-49a1-96d6-f35c216a409b';
const reference = '94e32355-1c69-462b-9f2a-77f2817cb24c';
export const booking = ['lk_subscription_booking_router_20260804', '6cffa6278ef875e4'];
const preview = 'lk_subscription_price_preview_20260908_router';
export const evaluators = ['lk_subscription_managed_policy_20260820', '34e66e06d53503bb',
  'lk_subscription_price_preview_20260908_evaluate'];
const pins = new Map([
  [booking[0], 'a75a23e7e29f90d4cab3aaaf1ae716f887442818ac13feb580c5f178a01c5058'],
  [booking[1], 'c1b5747d0c76ef23c67b9b4ce10f7e7e57c85abe355c3517a96a2092d0902c09'],
  [preview, '27d14e90bc84e64b1922cd39947593b34c860ca77c60e779b2a571bf8052e555'],
  [evaluators[0], '422b1bddf984ae6c73ce3a06947cae6c1acf84f0ffefdf4276acd9c3bd1051f0'],
  [evaluators[1], '869d7d8e630884fb14b9371f6754591ff13c5939ae624020338d0993fe2bb617'],
  [evaluators[2], '3e030794d6428eab202ec0472b8116f266f736581527a28e56e4b5beef71fa0e'],
]);

function once(source, anchor, next) {
  assert.equal(source.split(anchor).length, 2, 'Unexpected function anchor count');
  return source.replace(anchor, () => next);
}

export function transition(prior) {
  const match = prior.rules.filter(rule => rule.productId === reference);
  assert.equal(match.length, 1);
  assert.deepEqual(match[0], { productId: reference, planKey: 'friendship', enforceFrom: '2026-09-01',
    maxActiveBookings: 8, freeGameMinutesPerDay: 60, gameOverageDiscountPercent: 30,
    groupTrainingDiscountPercent: 50, tournamentDiscountPercent: 50 });
  assert(!prior.rules.some(rule => rule.productId === product));
  return buildPlanRulesTransition({ expectedPrior: prior, acceptEmptyPrior: true,
    desired: { ...prior, rules: [...prior.rules, { ...match[0], productId: product }] } });
}

// Evaluator-only input supplied by the booking/preview routers from server-resolved records.
// No external field, URL or page setting is an entitlement. The closed routers below never
// supply a positive payment proof. Enabling issuance needs a separate reviewed change.
export function included(binding, target, sku, station) {
  const key = target?.externalEventTypeId;
  const partner = /^viva:direction:(7608|7609|7610):/.test(key);
  if (binding?.policyProductId !== sku && binding?.ownedProductId !== sku) return !partner;
  if (binding?.policyProductId !== sku || binding?.ownedProductId !== sku
      || binding?.trkLetoPaid !== true || target?.resolutionSource !== 'SERVER' || !target.stationId) return false;
  if (partner && target.stationId !== station) return false;
  return ({
    'viva:direction:4588:type:1613': 'GAME',
    'viva:direction:7291:type:839': 'TOURNAMENT',
    'viva:direction:7608:type:1613': 'GAME',
    'viva:direction:7608:type:2349': 'GAME',
    'viva:direction:7609:type:2349': 'GROUP_TRAINING',
    'viva:direction:7610:type:2349': 'TOURNAMENT',
  })[key] === target.category && !!target.category;
}

function evaluator(source) {
  const anchor = '  const productBound = Object.prototype.hasOwnProperty.call(input, "lk1ProductBinding");';
  const start = source.indexOf('  } else if (category === "TOURNAMENT"\n    && target?.externalEventTypeId === "viva:direction:6977:type:2349"');
  const end = source.indexOf('  } else if (category === "GROUP_TRAINING"', start);
  assert(start > 0 && end > start);
  const original = source.slice(start, end);
  const extra = original.replaceAll(reference, product).replaceAll('6977:type:2349', '7610:type:2349')
    .replaceAll('lk1-vsk-tournament-visit', 'lk1-trk-leto-tournament-visit');
  const scoped = once(source, original, original + extra);
  return once(scoped, anchor, `${anchor}
  if (!(${included.toString()})(input.lk1ProductBinding, target, "${product}", "${studio}")) {
    block("EVENT_NOT_INCLUDED", "Не подтверждено право на корпоративное событие");
    return { selectedRule: null, surchargeMinor: 0, category };
  }`);
}

function router(source, isPreview) {
  // Stop before any legacy path, including a station exclusion or ambiguous ownership.
  const evidence = '  const evidence = { productId, productIdSource: source, extraProductIds };';
  let result = once(source, evidence, `${evidence}
  if (productId === "${product}" || extraProductIds.includes("${product}"))
    return { matched: true, code: "LK1_PRODUCT_RULE_OFF", ...evidence };`);
  const game = '  if (typeId === 2349 && directionId === 6975) return "open_game";';
  result = once(result, game, `${game}
  if (directionId === 7608 && (typeId === 2349 || typeId === 1613)) return "open_game";
  if (directionId === 7609 && typeId === 2349) return "group_training";
  if (directionId === 7610 && typeId === 2349) return "tournament";`);
  if (isPreview) {
    const metadata = '    const configured = previewRule([{ ...ctx.subscriptions[id], productId: row.productId.toLowerCase() }],';
    result = once(result, metadata, `    if (row.productId.toLowerCase() === "${product}"
      || (ctx.exercise && [7608, 7609, 7610].includes(previewDirectionId(canonical, ctx.exercise)))) {
      ctx.instanceErrors[id] = 'EVENT_NOT_INCLUDED';
      continue;
    }
${metadata}`);
    const residency = 'if (productId.toLowerCase()===RESIDENCY_PRODUCT_ID) {';
    return once(result, residency, `  if (productId.toLowerCase() === "${product}"
      || [7608, 7609, 7610].includes(previewDirectionId(canonical, exercise))) {
    quote(id, 'UNAVAILABLE', null, 0, 0, 'EVENT_NOT_INCLUDED'); continue;
  }
${residency}`);
  }
  const check = 'const orbitRefusal = lk1OrbitExerciseRefusal(ctx, exercise, selectedOwned);';
  result = once(result, check, `if ([7608, 7609, 7610].includes(exerciseDirectionId(exercise))) {
  return finishError(ctx, 409, "Запись по корпоративной подписке пока закрыта.", { code: "EVENT_NOT_INCLUDED" });
}
${check}`);
  const managed = '  const orbitRefusal = lk1OrbitExerciseRefusal(ctx, exercise, owned);';
  result = once(result, managed, `  if ([7608, 7609, 7610].includes(exerciseDirectionId(exercise))) return { code: "EVENT_NOT_INCLUDED" };
${managed}`);
  const recheck = '  const ownedSubscriptions = findOwnedSubscriptions(exercise, ctx.clientSubscriptionId);';
  result = once(result, recheck, `  if ([7608, 7609, 7610].includes(exerciseDirectionId(exercise))) {
    return prepareFailedUpdate(ctx, 409, "Запись по корпоративной подписке пока закрыта.", "EVENT_NOT_INCLUDED");
  }
${recheck}`);
  const refusal = 'const lk1IsVskTournament = (quote) => (';
  return once(result, refusal, `${refusal}
  (quote?.rule?.productId === "${product}" && quote.target?.category === "TOURNAMENT"
    && quote.target.externalEventTypeId === "viva:direction:7610:type:2349") ||`);
}

export function prepare(liveBytes, reviewedSha) {
  assert.equal(sha256(liveBytes), reviewedSha, 'Unreviewed source');
  const flow = JSON.parse(liveBytes);
  assert.equal(JSON.stringify(flow, null, 4), liveBytes.toString(), 'Unexpected disk serialization');
  const allowedChanges = [];
  for (const [id, pin] of pins) {
    const node = flow.find(n => n.id === id);
    assert(node?.type === 'function' && !node.d && flow.find(n => n.id === node.z)?.disabled === false);
    assert.equal(sha256(node.func), pin, 'Drift in ' + id);
    const fields = ['func'];
    if (booking.includes(id)) {
      assert.equal(sha256(node.initialize), 'c8cf148433772346e53b656510330f1d1681edc39432ed335f59a76b30d749d2');
      const start = node.initialize.indexOf('const lk1PlanRulesKey =');
      const end = node.initialize.indexOf('const lk1StationExclusionsKey');
      assert(start >= 0 && end > start);
      const prior = JSON.parse(node.initialize.slice(start, end).split('const lk1DesiredPlanRules = ')[1].split(';')[0]);
      const updated = transition(prior);
      node.initialize = node.initialize.slice(0, start) + updated.initialize + node.initialize.slice(end);
      new Function('global', node.initialize);
      fields.push('initialize');
    }
    node.func = evaluators.includes(id) ? evaluator(node.func) : router(node.func, id === preview);
    new Function('msg', 'node', 'global', 'env', node.func);
    allowedChanges.push({ id, fields });
  }
  const candidateBytes = Buffer.from(JSON.stringify(flow, null, 4));
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'trk-leto-closed-145',
    allowedChanges, allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, hash, output] = process.argv.slice(2);
  assert(file && hash && output);
  const { candidateBytes, contract } = prepare(fs.readFileSync(file), hash);
  fs.mkdirSync(output, { mode: 0o700 });
  fs.writeFileSync(output + '/candidate.json', candidateBytes, { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(output + '/contract.json', JSON.stringify(contract, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(contract.candidateSha256);
}
