import fs from 'node:fs';
import { applyEventTariffPair } from './eventTariffPairSource.mjs';
import { patchGameExpiredCheckoutRejoin } from './gameExpiredCheckoutRejoinSource.mjs';
export function eventPaymentRoutesSource() {
  return fs.readFileSync(new URL('../nodered_lk1_hub_nodes/event_payments.js', import.meta.url), 'utf8');
}
// Embedded library sources keep their module shape but drop the `export` keyword:
// the composed Node-RED function body has a single scope, so the reviewed module
// stays the only source of truth and declares the resolver exactly once.
export function planRulesSource() {
  const source = fs.readFileSync(new URL('./lk1PlanRules.mjs', import.meta.url), 'utf8');
  for (const symbol of ['const LK1_PLAN_RULES_GLOBAL =', 'const LK1_HUB_PRODUCT_ID =',
    'const LK1_STATION_EXCLUSIONS_GLOBAL =', 'function normalizePlanRules(',
    'function normalizeStationExclusions(', 'function resolveLk1Rule(',
    'function lk1ReadPlanRules(', 'function lk1ReadStationExclusions(']) {
    if (!source.includes(symbol)) throw new Error('Plan rules source drift: ' + symbol);
  }
  return source.replace(/^export /gm, '');
}
// The PRO-training exclusion is embedded the same way as the plan rules: the booking
// body declares it once, and the preview gets its own copy of the same module through
// `proTrainingEmbedding` in patch_nodered_subscription_price_preview.mjs.
export function proTrainingExclusionSource() {
  const source = fs.readFileSync(new URL('./proTrainingExclusion.mjs', import.meta.url), 'utf8');
  for (const symbol of ['const PRO_TRAINING_DIRECTION_IDS =', 'function isProTrainingName(',
    'function isProTrainingExercise(']) {
    if (!source.includes(symbol)) throw new Error('PRO training exclusion source drift: ' + symbol);
  }
  return source.replace(/^export /gm, '');
}
// The Topokraty exclusion is embedded exactly like the PRO-training one: the booking body
// declares it once, and the preview gets its own copy of the same module through
// `topokratyEmbedding` in patch_nodered_subscription_price_preview.mjs.
export function topokratyExclusionSource() {
  const source = fs.readFileSync(new URL('./topokratyExclusion.mjs', import.meta.url), 'utf8');
  for (const symbol of ['const TOPOKRATY_DIRECTION_IDS =', 'function isTopokratyName(',
    'function isTopokratyExercise(', 'function isTopokratyClubPack(']) {
    if (!source.includes(symbol)) throw new Error('Topokraty exclusion source drift: ' + symbol);
  }
  return source.replace(/^export /gm, '');
}
export function spanishTrainingExclusionSource() {
  return fs.readFileSync(new URL('./spanishTrainingExclusion.mjs', import.meta.url), 'utf8')
    .replace(/^export /gm, '');
}
export function freeCancellationProtocolSource() {
  return fs.readFileSync(new URL('./lk1FreeCancellation.mjs', import.meta.url), 'utf8').replace(/^export /gm, '');
}
// Keep the historical gateway source pinned. The current composition adds
// the checkout ceiling inside lk1Quote so the existing pre-write recheck
// and its recovery path also see an unverified quote.
export function applyEventTariffCeiling(source) {
  const anchor = '  target.basePriceMinor = proof.amountMinor;\n'
    + '  if (proof.kind === "EVENT_ONE_TIME") target.priceProductId = proof.productId;';
  const guard = `  if (ctx.caller === "http" && ["GROUP_TRAINING", "TOURNAMENT"].includes(target.category)
    && proof.kind === "EVENT_ONE_TIME" && proof.amountMinor > 1_000_000) {
    if (typeof lkDiagnostic === "function") {
      lkDiagnostic({ code: "LK1_EVENT_TARIFF_UNVERIFIED", reason: "amount_ceiling" });
    }
    return { code: "LK1_EVENT_TARIFF_UNVERIFIED" };
  }
`;
  if (source.split(anchor).length !== 2 || source.includes(guard)) throw Error('Event tariff ceiling anchor drift');
  return source.replace(anchor, () => guard + anchor);
}

export function hubGatewaySource() {
  const gateway = fs.readFileSync(new URL('../nodered_lk1_hub_nodes/gateway.js', import.meta.url), 'utf8');
  const source = applyEventTariffPair(applyEventTariffCeiling(gateway), 'booking');
  const marker = '// EVENT_PAYMENT_ROUTES';
  if (source.split(marker).length !== 2) throw new Error('Event payment source marker drift');
  if (/(?:const|let|var|function)\s+(?:LK1_PLAN_RULES_GLOBAL|LK1_PLAN_RULES_FROM|LK1_STATION_EXCLUSIONS_GLOBAL|resolveLk1Rule|normalizePlanRules|normalizeStationExclusions|lk1ReadPlanRules|lk1ReadStationExclusions)\b/
    .test(source)) {
    throw new Error('Gateway must not redeclare the embedded plan-rules symbols');
  }
  if (/(?:const|let|var|function)\s+(?:PRO_TRAINING_DIRECTION_IDS|PRO_TRAINING_NAME_TOKEN|proTrainingIsRecord|proTrainingStr|proTrainingNum|isProTrainingName|isProTrainingExercise|isProTrainingEnergyPack)\b/
    .test(source)) {
    throw new Error('Gateway must not redeclare the embedded PRO-training exclusion symbols');
  }
  if (/(?:const|let|var|function)\s+(?:TOPOKRATY_DIRECTION_IDS|TOPOKRATY_CLUB_PRODUCT_IDS|TOPOKRATY_NAME_TOKEN|topokratyIsRecord|topokratyStr|topokratyNum|isTopokratyName|isTopokratyExercise|isTopokratyClubPack)\b/
    .test(source)) {
    throw new Error('Gateway must not redeclare the embedded Topokraty exclusion symbols');
  }
  return freeCancellationProtocolSource() + planRulesSource() + proTrainingExclusionSource() + topokratyExclusionSource() + spanishTrainingExclusionSource()
    + patchGameExpiredCheckoutRejoin(source.replace(marker, () => eventPaymentRoutesSource()));
}

export const bookingReadbackSource = () => fs.readFileSync(new URL("../nodered_lk1_hub_nodes/booking_readback.js", import.meta.url), "utf8");
