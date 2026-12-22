import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { booking, evaluators } from './prepare_trk_leto.mjs';
import { preview } from './prepare_trk_leto_paid.mjs';
import { grantTarget, piterGrant } from './lib/trkLetoPiterGrant.mjs';
import { letoCheckout } from './lib/trkLetoCheckout.mjs';
import { buildExactGraphContract, sha256, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

export const piterSource = '52d6cc3b2d11699794eb7402859c4c38fe80de0d2f15d8ef25525fece72c1035';
const selectorSource = 'd7b88d1c3d275eaa2712352d580b4add85222411b2dbc184a0e29206db22eb1f';
const checkout = 'lk1_trk_leto_checkout_router';

// Embedded in the three usage builders. Only the server-selected Viva instance
// can prove visit coverage. An older instance may still lack the new pair.
export function piterCoverage(subscription) {
  const exact = (rows, ids) => Array.isArray(rows) && rows.length === ids.length
    && ids.every(id => rows.some(row => row?.id === id || row?.id === String(id)));
  return subscription?.hasStudioLimitation === false && subscription.hasDirectionLimitation === true
    && subscription.hasTypeLimitation === true
    && Number.isSafeInteger(subscription.visitsLeft) && subscription.visitsLeft > 0 && subscription.visitsLeft <= 30
    && exact(subscription.availableDirections, [4588, 5550, 7291, 7608, 7610])
    && exact(subscription.availableTypes, [839, 1013, 1613, 2349]);
}

// Called inside the paid Leto network branch after the Moscow-day and
// ownership checks. Only a used visit can switch this event to a money quote.
export function piterBenefit(usage, atLimit, covered) {
  const visits = usage?.subscriptionVisitsLeft;
  const daily = usage?.usedOrReservedVisitsToday;
  if (!Number.isSafeInteger(visits) || visits < 1 || visits > 30
    || !Number.isSafeInteger(daily) || daily < 0) return 'UNAVAILABLE';
  if (daily > 0) return 'DISCOUNT';
  if (atLimit) return 'LIMIT';
  return covered === true ? 'VISIT' : 'UNAVAILABLE';
}

function once(text, anchor, replacement) {
  assert.equal(text.split(anchor).length, 2, 'Unexpected Piter anchor count');
  return text.replace(anchor, () => replacement);
}

function patchEvaluator(text) {
  const anchor = '  } else if (letoNetwork) {';
  let next = once(text, anchor, `${anchor}
    const piter = target.externalEventTypeId === "viva:direction:5550:type:1013"
      ? (${piterBenefit.toString()})(usage, decision.aboveActiveLimit, input.lk1ProductBinding.trkLetoPiterCovered)
      : "DISCOUNT";`);
  const error = '      block("LK1_POLICY_INVALID", "Скидка на событие не подтверждена");';
  return once(next, error, `${error}
    } else if (piter === "LIMIT") {
      block("ACTIVE_SERVICES_LIMIT_REACHED", "Достигнут лимит активных записей по подписке");
    } else if (piter === "UNAVAILABLE") {
      block("EVENT_NOT_INCLUDED", "Не подтверждено право на посещение турнира по подписке");
    } else if (piter === "VISIT") {
      decision.subscriptionVisitCount = 1;
      selectedRule = { ruleId: "lk1-trk-leto-tournament-visit", kind: "FREE_ENTITLEMENT" };`);
}

function patchRouter(text, isPreview) {
  const paid = 'trkLetoPaid:letoReady(ctx,ctx.clientSubscriptionId)';
  if (isPreview) {
    return once(text, paid, `${paid},
        trkLetoPiterCovered:(${piterCoverage.toString()})(ctx.lk1ProductIdentity?.subscription)`);
  }
  // The target is part of the persisted quote fingerprint. Recomputing it
  // on the fresh instance before dispatch detects loss of coverage through
  // the existing quote-change and tournament admission recovery paths.
  const price = '  if (proof.kind === "EVENT_ONE_TIME") target.priceProductId = proof.productId;';
  let next = once(text, price, `${price}
  if (configured.rule.productId === leto.product && target.category === "TOURNAMENT"
    && target.externalEventTypeId === "viva:direction:5550:type:1013"
    && (${piterCoverage.toString()})(ctx.lk1ProductIdentity?.subscription)) {
    target.trkLetoPiterCovered = true;
  }`);
  next = once(next, paid, `${paid}, trkLetoPiterCovered:ctx.lk1.target.trkLetoPiterCovered === true`);
  return next;
}

function bindGrant(text, isPreview, pin) {
  assert.match(pin, /^[a-f0-9]{64}$/);
  const crypto = isPreview ? 'preview350Crypto' : 'splitCreateTimingCrypto';
  let next = once(text, 'const leto = (function letoPayment()', 'const paidLeto = (function letoPayment()');
  next = once(next, 'const letoRead = function readProof', `const grantTarget = ${grantTarget.toString()};
const leto = (${piterGrant.toString()})(paidLeto, ${crypto}, "${pin}", ${piterCoverage.toString()});
const letoRead = function readProof`);
  const binding = 'trkLetoPaid:letoReady(ctx,ctx.clientSubscriptionId)';
  next = once(next, binding, binding + ' && (!ctx.letoProof?.piterGrant || grantTarget(ctx.lk1.target))');
  if (isPreview) {
    const accept = 'if (check.proof && letoBenefitsEnabled) ctx.letoProofs[id] = check.proof;';
    return once(next, accept, `if (check.proof && letoBenefitsEnabled && (!check.proof.piterGrant
      || (eventCategory === "TOURNAMENT" && ctx.exercise
        && canonical.managedExternalEventTypeId(ctx.exercise) === "viva:direction:5550:type:1013"))) ctx.letoProofs[id] = check.proof;`);
  }
  // The same server-owned direction guard runs on first read, quote
  // and recheck. Keep each gateway's original refusal / cleanup path.
  const gate = '[7608, 7609, 7610].includes(exerciseDirectionId(exercise)) && !letoReady(ctx,ctx.clientSubscriptionId)';
  assert.equal(next.split(gate).length, 4);
  next = next.replaceAll(gate, `(${gate})
    || (ctx.letoProof?.piterGrant && (resolveCategory(exercise) !== "tournament"
      || managedExternalEventTypeId(exercise) !== "viva:direction:5550:type:1013"))`);
  const dispatch = '|| ctx.lk1.letoTransaction!==ctx.letoProof.transaction';
  return once(next, dispatch, `${dispatch}
      || (ctx.letoProof.piterGrant && !grantTarget(ctx.lk1.target))`);
}

export function preparePiter(liveBytes, grantPin) {
  assert.equal(sha256(liveBytes), piterSource, 'Unexpected live graph');
  const flow = JSON.parse(liveBytes);
  const ids = [...evaluators, ...booking, preview, checkout];
  for (const id of ids) {
    const node = flow.find(n => n.id === id);
    assert.equal(node?.type, 'function');
    if (evaluators.includes(id)) {
      node.func = patchEvaluator(node.func);
    } else if (id === checkout) {
      const start = node.func.indexOf('function letoCheckout(');
      const end = node.func.indexOf(')(msg,global,nodeCrypto,nodeUrl,api,true);', start);
      assert(start > 0 && end > start);
      node.func = once(node.func, node.func.slice(start, end), letoCheckout.toString());
    } else {
      node.func = patchRouter(node.func, id === preview);
      if (grantPin !== undefined) node.func = bindGrant(node.func, id === preview, grantPin);
    }
    new Function('msg', 'node', 'global', 'env', node.func);
  }
  const candidateBytes = Buffer.from(JSON.stringify(flow, null, 4));
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'trk-leto-piter-visit',
    allowedChanges: ids.map(id => ({ id, fields: ['func'] })), allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}

export function preparePiterPair(liveBytes, selector, grantPin) {
  assert.equal(sha256(selector), selectorSource, 'Unexpected launcher');
  const candidate = preparePiter(liveBytes, grantPin);
  const anchor = 'digest === "' + piterSource + '"';
  const selectorNext = once(selector.toString(), anchor, anchor + ' || digest === "' + candidate.contract.candidateSha256 + '"');
  return { ...candidate, selectorNext };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, selectorPath, out, pinFile] = process.argv.slice(2);
  const { candidateBytes, contract, selectorNext } = preparePiterPair(fs.readFileSync(file), fs.readFileSync(selectorPath),
    pinFile === undefined ? undefined : fs.readFileSync(pinFile, 'utf8').trim());
  fs.mkdirSync(out, { mode: 0o700 });
  const write = (name, data) => fs.writeFileSync(out + '/' + name, data, { mode: 0o600, flag: 'wx' });
  write('candidate.flow.json', candidateBytes);
  write('contract.json', JSON.stringify(contract, null, 2) + '\n');
  write('selector.next', selectorNext);
  console.log(sha256(candidateBytes), sha256(selectorNext));
}
