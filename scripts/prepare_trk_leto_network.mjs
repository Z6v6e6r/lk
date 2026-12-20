import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { evaluators, product, studio } from './prepare_trk_leto.mjs';
import { specialTournament } from './prepare_trk_leto_special.mjs';
import { buildExactGraphContract, sha256, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

export const networkSource = '3964ee5a4e30929394db134970438a7358f87d8dcd13be172fcfeaaaaa3a4e24';
const selectorSource = 'f8c1a62a56664cbe1c6405b9d5dacf5b2d2822ee7c4af1804fb8d098b3d940b6';

// Embedded verbatim in preview and both booking evaluators. These shared events
// are discounted from a Viva tariff and never extend the provider's visit scope.
export function networkDiscount(binding, target, sku) {
  if (binding?.policyProductId !== sku || binding.ownedProductId !== sku || binding.trkLetoPaid !== true
    || target?.resolutionSource !== 'SERVER' || typeof target.stationId !== 'string' || !target.stationId.trim()
    || typeof target.externalEventTypeId !== 'string' || target.proTraining === true) return false;
  const event = target.externalEventTypeId;
  // Match the entire canonical pair. Type 839 also includes unrelated events.
  if (target.category === 'TOURNAMENT') {
    return [2617, 3070, 3498, 4099, 4769, 4772, 4790, 5278].some(id => event === 'viva:direction:' + id + ':type:839')
      || [3284, 5280, 5550, 6143].some(id => event === 'viva:direction:' + id + ':type:1013');
  }
  if (target.category === 'GROUP_TRAINING') {
    return [3107, 3164, 3165, 3685, 3686, 3687, 5551, 6326, 6859].some(id => event === 'viva:direction:' + id + ':type:605')
      || [2680, 2744, 3935, 4474, 4475, 4476, 5549].some(id => event === 'viva:direction:' + id + ':type:847');
  }
  return false;
}

function once(text, anchor, replacement) {
  assert.equal(text.split(anchor).length, 2, 'Unexpected anchor count');
  return text.replace(anchor, () => replacement);
}

export function patchNetwork(text) {
  const prior = `const letoSpecial = (${specialTournament.toString()})(input.lk1ProductBinding, target, "${product}", "${studio}");`;
  let next = once(text, prior, `const letoNetwork = (${networkDiscount.toString()})(input.lk1ProductBinding, target, "${product}");`);
  next = once(next, 'if (!letoSpecial &&', 'if (!letoNetwork &&');
  next = once(next, `  } else if (letoSpecial) {
    if (rule.tournamentDiscountPercent !== 50) {
      block("LK1_POLICY_INVALID", "Скидка на турнир не подтверждена");`, `  } else if (letoNetwork) {
    const percent = category === "TOURNAMENT" ? rule.tournamentDiscountPercent : rule.groupTrainingDiscountPercent;
    if (percent !== 50) {
      block("LK1_POLICY_INVALID", "Скидка на событие не подтверждена");`);
  return once(next, 'selectedRule = { ruleId: "lk1-tournament", kind: "PERCENT_DISCOUNT", percentage: 50 };',
    'selectedRule = { ruleId: "lk1-" + category.toLowerCase(), kind: "PERCENT_DISCOUNT", percentage: percent };');
}

export function prepareNetwork(liveBytes) {
  assert.equal(sha256(liveBytes), networkSource, 'Unexpected live graph');
  const flow = JSON.parse(liveBytes);
  for (const id of evaluators) {
    const node = flow.find(n => n.id === id);
    assert.equal(node?.type, 'function');
    node.func = patchNetwork(node.func);
    new Function('msg', 'node', 'global', 'env', node.func);
  }
  const candidateBytes = Buffer.from(JSON.stringify(flow, null, 4));
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'trk-leto-network-discounts',
    allowedChanges: evaluators.map(id => ({ id, fields: ['func'] })), allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}

export function prepareNetworkPair(liveBytes, selector) {
  assert.equal(sha256(selector), selectorSource, 'Unexpected launcher');
  const candidate = prepareNetwork(liveBytes);
  const anchor = 'digest === "' + networkSource + '"';
  const selectorNext = once(selector.toString(), anchor, anchor + ' || digest === "' + candidate.contract.candidateSha256 + '"');
  return { ...candidate, selectorNext };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, selectorPath, out] = process.argv.slice(2);
  const { candidateBytes, contract, selectorNext } = prepareNetworkPair(fs.readFileSync(file), fs.readFileSync(selectorPath));
  fs.mkdirSync(out, { mode: 0o700 });
  const write = (name, data) => fs.writeFileSync(out + '/' + name, data, { mode: 0o600, flag: 'wx' });
  write('candidate.flow.json', candidateBytes);
  write('contract.json', JSON.stringify(contract, null, 2) + '\n');
  write('selector.next', selectorNext);
  console.log(sha256(candidateBytes), sha256(selectorNext));
}
