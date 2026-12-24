import { RESIDENCY_PRODUCT_ID } from './residencyBookingContext.mjs';
import { createHash } from 'node:crypto';

export const previewRouterId = 'lk_subscription_price_preview_20260908_router';
export const installedRouterHash = 'e1f05251de1e50df9da3f2bb264672d3e62a1027cd3b9cb32c43363319e99fd0';
const hash = source => createHash('sha256').update(source).digest('hex');

// A read-only release transform. Preserve the generated helpers, diagnostics and
// all unrelated functions from the exact installed graph. Never deploy from here.
export function withPreviewUsageShortcut(source) {
  function insertBefore(anchor, addition) {
    if (source.split(anchor).length !== 2) throw new Error('Preview router anchor drift');
    source = source.replace(anchor, () => addition + anchor);
  }
  if (source.includes('ctx.previewUsageSkipped')) throw new Error('Already applied');
  insertBefore("  return http('activeBookings',", `  // No allowance can apply to this whole batch. Never fabricate empty usage:
  // a later rule match must stop before any usage-dependent calculation.
  const direction = eventRoute && previewDirectionId(canonical, ctx.exercise);
  const supported = eventRoute
    ? eventRoute.category === 'group_training' && Number.isInteger(direction)
      && direction > 0 && direction !== 6233 && ctx.target.expertTraining !== true
    : ctx.existingGame === true;
  const noUsage = supported && ctx.requestedIds.length > 0 && ctx.requestedIds.every(id => {
    const productId = ctx.metadata[id]?.productId;
    // The installed Residency path evaluates a separate proof before visit balance.
    if (!productId || productId.toLowerCase() === ${JSON.stringify(RESIDENCY_PRODUCT_ID)}) return false;
    if (eventRoute) return ctx.rules[id]?.matched === false || ctx.rules[id]?.legacy === true;
    return ctx.subscriptions[id]?.visitsLeft === 0;
  });
  if (noUsage) {
    ctx.previewUsageSkipped = true;
    return beginPreviewPricing();
  }
`);
  const pricing = source.match(/ {2}ctx\.operations = msg\.payload;\n( {2}if \(eventRoute\) return http\('groupTariff',[^\n]+\n {2}return http\('room',[^\n]+\n)\}/);
  if (!pricing) throw new Error('Preview pricing drift');
  source = source.replace(pricing[0], () => `  ctx.operations = msg.payload;
  return beginPreviewPricing();
}
function beginPreviewPricing() {
${pricing[1]}}`);
  insertBefore('  // Never expose a legacy/full-price subscription path or another plan on PRO.', `  if (ctx.previewUsageSkipped && (!eventRoute || ctx.previewResolved)) {
    return stop('LK1_ALLOWANCE_READ_FAILED');
  }
`);
  return source;
}

export function preparePreviewUsageCandidate(flow) {
  const routers = flow.filter(node => node.id === previewRouterId);
  if (routers.length !== 1 || routers[0].type !== 'function' || hash(routers[0].func) !== installedRouterHash) {
    throw new Error('Expected the reviewed preview router');
  }
  const func = withPreviewUsageShortcut(routers[0].func);
  return flow.map(node => node === routers[0] ? { ...node, func } : node);
}
