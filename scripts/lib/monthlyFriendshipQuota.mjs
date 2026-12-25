import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Pin the reviewed assignment without putting customer identifiers in a flow.
// enabled is the only mutable field between the closed and open phases.
function openingKey(config) {
  const { version, owner, writer, tenantId, ledgerId, inventoryId, productId, costMinor, epoch } = config;
  return JSON.stringify([version, owner, writer, tenantId, ledgerId, inventoryId, productId, costMinor,
    epoch.startedAt, epoch.limit, epoch.active, epoch.refunded, epoch.expired, epoch.refundRestoresCapacity]);
}

export const monthlyOpeningDigest = config => createHash('sha256').update(openingKey(config)).digest('hex');

// Embedded in the three LK1 functions. Only the server's reviewed opening
// reconciliation may bridge old invoices and a sale outside the LK journal.
function monthlyFriendshipQuota(counter, rows, global, env, custody, now, verifyOpening) {
  const inventory = 'ab_leto_20260910_epoch_friendship';
  const product = 'b2e6a9d4-53b5-4f79-87ec-3fb076381e9b';
  const start = '2026-12-10T21:00:00.000Z';
  try {
    const owner = global.get('monthly_friendship_custody_binding');
    const config = JSON.parse(env.get('LK1_MONTHLY_FRIENDSHIP_BINDING'));
    const opening = config.epoch;
    if (!verifyOpening(config) || counter.counterKey !== 'friendship' || counter.inventoryId !== inventory || counter.productId !== product
      || (counter.providerProductCostMinor ?? counter.productCostMinor ?? counter.priceMinor) !== 980000 || counter.unlimited === true
      || counter.stagedRelease !== true || counter.dailyCapEnabled === true || counter.dailyLimit !== 7
      || !Array.isArray(rows) || !Number.isFinite(now) || now < Date.parse(start)
      || owner?.version !== 1 || owner.enabled !== true || !owner.tenantId || !owner.owner
      || owner.inventoryId !== inventory || owner.productId !== product || owner.costMinor !== 980000
      || owner.writer !== 'piter_atomic_router_20260903' || owner.ledgerId !== custody.id(owner.tenantId, inventory)
      || !['version','enabled','tenantId','owner','ledgerId','inventoryId','writer','productId','costMinor'].every(k => owner[k] === config[k])
      || opening?.startedAt !== start || opening.limit !== 7
      || typeof opening.refundRestoresCapacity !== 'boolean'
      || !Array.isArray(opening.expired) || opening.expired.length !== 3) return null;
    const ids = [opening.active, opening.refunded, ...opening.expired];
    if (new Set(ids).size !== ids.length || !ids.every(id => typeof id === 'string'
      && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))) return null;

    const ledgers = rows.filter(r => r?.documentType === custody.kind && r.inventoryId === inventory);
    const ledger = ledgers[0];
    if (ledgers.length !== 1 || ledger._id !== owner.ledgerId || !custody.validate(ledger)) return null;
    // The existing owner validates orphaned, duplicated and contradictory projections.
    custody.countingRows(rows, ledger);
    // The one-hour plan is a seven-place DAILY window, reset at 10:00 Europe/Moscow.
    // Count paid seats and unresolved custody holds only for the window being served;
    // an earlier window (or its unresolved hold) must not consume today's seats.
    const day = counter.dailyDropDate;
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)
      || day !== new Date(now - 7 * 3600000).toISOString().slice(0, 10)) return null;
    const legacy = new Map([[opening.refunded, 'PAID'], ...opening.expired.map(id => [id, 'FAILED'])]);
    let paidCount = 0;
    let reservedCount = 0;
    for (const row of rows) {
      if (row === ledger || row?.inventoryId !== inventory) continue;
      if (row.counterKey !== 'friendship' || (row.tenant_id != null && row.tenant_id !== owner.tenantId)) return null;
      if (row.monthlyCustody != null) {
        if (row.monthlyCustody.ledgerId !== owner.ledgerId) return null;
        continue;
      }
      const created = Date.parse(row.createdAt);
      const paid = row.paidAt == null ? created : Date.parse(row.paidAt);
      if (!Number.isFinite(created) || !Number.isFinite(paid)) return null;
      if (Math.max(created, paid) < Date.parse(start)) continue;
      // Any new legacy writer, unexpected status, duplicate or missing receipt closes admission.
      if (row.productId !== product || !legacy.has(row.transactionId) || legacy.get(row.transactionId) !== row.status) return null;
      legacy.delete(row.transactionId);
      if (row.dailyDropDate === day && row.status === 'PAID') paidCount += 1;
    }
    if (legacy.size) return null;
    for (const op of ledger.operations) {
      if (op.request.productId !== product || op.request.providerProductCostMinor !== owner.costMinor
        || Date.parse(op.createdAt) < Date.parse(start) || ids.includes(op.transactionId)) return null;
      if (op.request.dailyDropDate !== day) continue;
      if (op.state === 'PAID') paidCount++;
      else if (op.state !== 'CLOSED_UNPAID') reservedCount++;
    }
    return { paidCount, reservedCount, totalLimit: counter.dailyLimit };
  } catch { return null; }
}

export function withMonthlyFriendshipQuota(name, source, digest) {
  if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) throw Error('MONTHLY_OPENING_DIGEST_REQUIRED');
  const insert = (anchor, before) => {
    if (source.split(anchor).length !== 2) throw Error('MONTHLY_QUOTA_ANCHOR_DRIFT');
    source = source.replace(anchor, () => before + '\n' + anchor);
  };
  if (name === 'status_response') {
    insert('    const quotaAdjustment = state.counterKey', `    if (state.counterKey === 'friendship') {
      const quota = monthlyFriendshipQuota(state, rows, global, env, monthlyFriendshipCustody, now, verifyMonthlyOpening);
      if (quota) Object.assign(state, quota);
      else Object.assign(state, { totalLimit: 0, paidCount: 0, reservedCount: 0,
        bindingReady: false, bindingError: 'MONTHLY_FRIENDSHIP_QUOTA_UNAVAILABLE',
        stagedRelease: false, dailyCapEnabled: false, dailyDropActive: false, dailyLimit: 0,
        dailyDropDate: null, dailyDropStartsAt: null, releasePhase: null, releaseStartDate: '2026-12-11',
        launchLimit: 0, launchPaidCount: 0, launchReservedCount: 0, launchRemainingCount: 0, launchCompletedAt: null });
    }`);
  } else if (name === 'purchase_limit' || name === 'atomic') {
    if (name === 'atomic') {
      insert("        return cas('monthly_dispatch_ack', c.dispatch", `        const quota = monthlyFriendshipQuota(ctx, rows, globalContext, env, c, Date.parse(now()), verifyMonthlyOpening);
        if (!quota || quota.paidCount + quota.reservedCount > quota.totalLimit) {
          return reply('MONTHLY_FRIENDSHIP_QUOTA_UNAVAILABLE', 503);
        }`);
      insert('      const probe = capacityProbe(', '      probeCtx.quotaRows = rows;');
    }
    insert('const totalLimit = stagedRelease', `if (ctx.counterKey === 'friendship') {
  const quota = monthlyFriendshipQuota(ctx, ${name === 'atomic' ? 'ctx.quotaRows' : 'msg.payload'}, global, env, monthlyFriendshipCustody, now, verifyMonthlyOpening);
  if (!quota || !stagedRelease || !dailyDropActive || dailyLimit !== quota.totalLimit || ctx.dailyCapEnabled === true
    || global.get('summer_subscription_friendship_admission_closed') === true) {
    return failMsg(503, 'Покупка требует сверки', { code: 'MONTHLY_FRIENDSHIP_QUOTA_UNAVAILABLE' });
  }
  ctx.monthlyCustodyRequired = true;
  paidCount = quota.paidCount;
  reservedCount = quota.reservedCount;
  dailyPaidCount = quota.paidCount;
  dailyReservedCount = quota.reservedCount;
}`);
  } else throw Error('MONTHLY_QUOTA_NODE_UNKNOWN');
  const common = readFileSync(new URL('../nodered_direct_checkout_recovery_nodes/common.js', import.meta.url), 'utf8');
  const hash = common.match(/function dcrSha\(text\) \{[\s\S]*?\n\}/)?.[0];
  if (!hash) throw Error('MONTHLY_HASH_SOURCE_DRIFT');
  return [monthlyFriendshipQuota.toString(), 'function verifyMonthlyOpening(config) {',
    hash, openingKey.toString(), `return dcrSha(openingKey(config)) === '${digest}';`, '}', source].join('\n');
}
