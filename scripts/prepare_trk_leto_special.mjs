import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { evaluators, included, product, studio } from './prepare_trk_leto.mjs';
import { buildExactGraphContract, sha256, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

export const specialSource = '2f54f2806bf855f0221ec80adf26a8e8646e8a7608597df50a6b9c8b73d1e9c5';
const selectorSource = 'c632b6f1bcabcfe954f3f75c2bd1063b0907ca6673de6149c3c174386e67b914';

// 5550 is a shared tournament. Never make this direction exclusive to Leto.
export function specialTournament(binding, target, sku, station) {
  return binding?.policyProductId === sku && binding.ownedProductId === sku
    && binding.trkLetoPaid === true && target?.resolutionSource === 'SERVER'
    && target.stationId === station && target.category === 'TOURNAMENT'
    && target.externalEventTypeId === 'viva:direction:5550:type:1013';
}

function once(text, anchor, replacement) {
  assert.equal(text.split(anchor).length, 2, 'Unexpected anchor count');
  return text.replace(anchor, () => replacement);
}

export function patchSpecial(text) {
  const gate = `  if (!(${included.toString()})(input.lk1ProductBinding, target, "${product}", "${studio}")) {`;
  const scoped = once(text, gate, `  const letoSpecial = (${specialTournament.toString()})(input.lk1ProductBinding, target, "${product}", "${studio}");
  if (!letoSpecial && !(${included.toString()})(input.lk1ProductBinding, target, "${product}", "${studio}")) {`);
  // The shared free-first-event policy must never convert this discount into a visit.
  const generic = '  } else if (["GROUP_TRAINING", "TOURNAMENT"].includes(category)) {';
  return once(scoped, generic, `  } else if (letoSpecial) {
    if (rule.tournamentDiscountPercent !== 50) {
      block("LK1_POLICY_INVALID", "Скидка на турнир не подтверждена");
    } else {
      decision.subscriptionVisitCount = 0;
      selectedRule = { ruleId: "lk1-tournament", kind: "PERCENT_DISCOUNT", percentage: 50 };
    }
${generic}`);
}

export function prepareSpecial(liveBytes) {
  assert.equal(sha256(liveBytes), specialSource, 'Unexpected live graph');
  const flow = JSON.parse(liveBytes);
  for (const id of evaluators) {
    const node = flow.find(n => n.id === id);
    assert.equal(node?.type, 'function');
    node.func = patchSpecial(node.func);
    new Function('msg', 'node', 'global', 'env', node.func);
  }
  const candidateBytes = Buffer.from(JSON.stringify(flow, null, 4));
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'trk-leto-special-5550',
    allowedChanges: evaluators.map(id => ({ id, fields: ['func'] })), allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}

export function specialSelector(selector, liveBytes) {
  assert.equal(sha256(selector), selectorSource);
  const target = sha256(prepareSpecial(liveBytes).candidateBytes);
  const anchor = 'digest === "' + specialSource + '"';
  assert(!selector.includes(target));
  return once(selector.toString(), anchor, anchor + ' || digest === "' + target + '"');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, selectorPath, out] = process.argv.slice(2);
  const liveBytes = fs.readFileSync(file);
  const { candidateBytes, contract } = prepareSpecial(liveBytes);
  const selector = specialSelector(fs.readFileSync(selectorPath), liveBytes);
  fs.mkdirSync(out, { mode: 0o700 });
  const write = (name, data) => fs.writeFileSync(out + '/' + name, data, { mode: 0o600, flag: 'wx' });
  write('candidate.flow.json', candidateBytes);
  write('contract.json', JSON.stringify(contract, null, 2) + '\n');
  write('selector.next', selector);
  console.log(sha256(candidateBytes), sha256(selector));
}
