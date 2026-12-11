import { monthlyFriendshipCustody as custody } from './monthlyFriendshipCustody.mjs';

// This input belongs to the release owner. Never source it from a purchase,
// a provider URL, the old sales rows or the caller's tenant selection.
export function monthlyOwnerBinding(value) {
  const inventoryId = 'ab_leto_20260910_epoch_friendship';
  const text = s => typeof s === 'string' && s.length > 0 && s.length <= 256
    && s === s.trim() && !/[\x00-\x1f\x7f]/u.test(s);
  if (value?.version !== 1 || typeof value.enabled !== 'boolean'
    || !text(value.tenantId) || !text(value.owner) || value.inventoryId !== inventoryId
    || value.writer !== 'piter_atomic_router_20260903'
    || value.productId !== 'b2e6a9d4-53b5-4f79-87ec-3fb076381e9b' || value.costMinor !== 980000
    || value.ledgerId !== 'monthly-friendship:' + encodeURIComponent(value.tenantId) + ':' + inventoryId)
    throw Error('MONTHLY_OWNER_BINDING_INVALID');
  const { version, enabled, tenantId, owner, writer, productId, costMinor, ledgerId } = value;
  return { version, enabled, tenantId, owner, writer, productId, costMinor, ledgerId, inventoryId };
}

// A plan only. The operator owns the exclusive writer fence, the actual
// insertOne and the majority readback. A retry never resets an existing ledger.
export function planMonthlyBootstrap(input, rows, now) {
  const binding = monthlyOwnerBinding(input);
  if (binding.enabled || !Array.isArray(rows)) throw Error('MONTHLY_BOOTSTRAP_NOT_CLOSED');
  const { tenantId, inventoryId, ledgerId } = binding;
  const docs = rows.filter(r => r?.documentType === custody.kind || r?._id === ledgerId);
  if (rows.some(r => !r || r.inventoryId !== inventoryId
    || (r.tenant_id != null && r.tenant_id !== tenantId) || (r.tenantId != null && r.tenantId !== tenantId)))
    throw Error('MONTHLY_BOOTSTRAP_SCOPE_CONFLICT');
  if (docs.length) {
    if (docs.length !== 1 || docs[0]._id !== ledgerId || !custody.validate(docs[0]))
      throw Error('MONTHLY_BOOTSTRAP_LEDGER_CONFLICT');
    custody.countingRows(rows, docs[0]);
    return { action: 'EXISTING', binding, revision: docs[0].revision };
  }
  if (rows.some(r => r.monthlyCustody != null || r._id?.toString().startsWith(ledgerId + ':')))
    throw Error('MONTHLY_BOOTSTRAP_ORPHAN');
  return { action: 'INSERT_ONLY', binding, document: custody.initial({
    tenant_id: tenantId, inventoryId, counterKey: 'friendship',
  }, now), options: { writeConcern: { w: 'majority', j: true } } };
}

function installMonthlyOwner(env, global, parse) {
  const key = 'monthly_friendship_custody_binding';
  const previous = global.get(key);
  const raw = env.get('LK1_MONTHLY_FRIENDSHIP_BINDING');
  if (raw == null && previous == null) return;
  try {
    const next = parse(JSON.parse(raw));
    if (previous != null && (previous.tenantId !== next.tenantId || previous.inventoryId !== next.inventoryId
      || previous.owner !== next.owner || previous.writer !== next.writer)) throw Error('OWNER_CHANGED');
    global.set(key, next);
  } catch {
    // Preserve readback on configuration loss. Never fall back to the legacy
    // POST path when an owner has been configured.
    global.set(key, { ...previous, version: 1, enabled: false });
  }
}
export const monthlyOwnerInitializer = () =>
  '\n(' + installMonthlyOwner.toString() + ')(env, global, ' + monthlyOwnerBinding.toString() + ');\n';
