import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { bindLocked147 } from './locked_147.mjs';

export const futurePins = {
  flow: '406675f8633c8641a9430f5c1a1297e9a5922a12f89e82c2c03edb42ca3b0c51',
  gateway: '380b73196d953b40fff9d1f8994255c4147a2262f18e3eb0e89e87b614784637',
};

// Extend the closed #813 preimage only. No changes to Orbit, historical
// profiles, the launch bridge, cursor format, live-check cadence or lock.
export function bindFuture147(payload, files) {
  bindLocked147(payload, files);
  function edit(file, changes) {
    let source = payload.get(file).toString();
    for (const [anchor, replacement] of changes) {
      if (source.split(anchor).length !== 2) throw Error('FUTURE_147_ANCHOR_' + file);
      source = source.replace(anchor, () => replacement);
    }
    const bytes = Buffer.from(source);
    payload.set(file, bytes);
    files[file] = createHash('sha256').update(bytes).digest('hex');
  }
  edit('lib/lk1LiveGatewayGuard.mjs', [
    ['fd2a022b881ddd94456ad67446e0e0dece173030f628ec5c266592b32bc586d4', futurePins.flow],
    ['b2cd15c77ceeab81ff17ce33a6d67a9c5ec8b499f543c2018ab8bb369c2c36f4', futurePins.gateway],
  ]);
  edit('lib/lk1UnpaidBookingCancellation.mjs', [
    [' || (!allowStarted && iso(lk1.target.startsAt) <= current)', ''],
    ["  return { reason: 'ELIGIBLE' };",
      "  if (!allowStarted && iso(lk1.target.startsAt) <= current) return { reason: 'SERVICE_STARTED' };\n  return { reason: 'ELIGIBLE' };"],
    ['function classifyLk1Booking(op, booking) {', "function classifyLk1Booking(op, booking, carrier = 'ON_PLACE') {"],
    ['  const flags = [booking.isCancelled,', `  const due = booking.amountDue;
  if (carrier === 'ON_PLACE' && (
    (booking.transactionId != null && booking.transactionId !== op.lk1.transactionId)
    || booking.clientOneTimeId || booking.isFamilyBooking
    || (due != null && (!record(due) || (due.state != null && due.state !== 'UNPAID')
      || [due.paidKopecks, due.refundedKopecks].some(v => v != null && v !== 0)
      || (due.transactionIds != null && (!Array.isArray(due.transactionIds)
        || due.transactionIds.some(id => id !== op.lk1.transactionId))))))) {
    return { reason: 'BOOKING_PAYMENT_STATE_UNSAFE' };
  }
  const flags = [booking.isCancelled,`],
    ["booking.paymentType !== 'ON_PLACE' && booking.paymentMethod !== 'ON_PLACE'",
      'booking.paymentType !== carrier && booking.paymentMethod !== carrier'],
    ["booking.paymentType !== undefined && booking.paymentType !== 'ON_PLACE'",
      'booking.paymentType !== undefined && booking.paymentType !== carrier'],
    ["booking.paymentMethod !== undefined && booking.paymentMethod !== 'ON_PLACE'",
      'booking.paymentMethod !== undefined && booking.paymentMethod !== carrier'],
  ]);
  const policy = readFileSync(new URL('./future_scan.mjs', import.meta.url), 'utf8')
    .replace('./deployed_147/', './');
  edit('lib/lk1UnpaidScanCursor.mjs', [['import crypto from', policy + '\nimport crypto from']]);
  edit('run_lk1_unpaid_booking_cancellation.mjs', [
    ['createLk1VivaCancellationProvider, reconcileLk1UnpaidBooking,', 'createLk1VivaCancellationProvider,'],
    ['isValidLk1ZonedInstant, buildLk1UnpaidScanQuery', 'isValidLk1ZonedInstant'],
    ['import { acquireLk1UnpaidScanLock,', 'import { futureScanQuery, scanMonitor, visitFuture, acquireLk1UnpaidScanLock,'],
    ['function waitForNextCycle()', 'function waitForNextCycle(delay = intervalMs)'],
    ['setTimeout(finish, intervalMs)', 'setTimeout(finish, delay)'],
    ['  async function scanPhase(phase, limit) {', `  const monitor = scanMonitor();
  async function scanPhase(phase, limit) {`],
    [': buildLk1UnpaidScanQuery({', ': futureScanQuery({'],
    [': await reconcileLk1UnpaidBooking({ op, operations, provider, cohortFrom: cutoffIso, mode, shouldStop });',
      ': await visitFuture({ op, operations, provider, cohortFrom: cutoffIso, mode, shouldStop }, monitor.observe);'],
    ["          if (result.state !== 'SKIPPED'", `          if (phase === 'UNCLAIMED') monitor.result(result);
          if (result.state !== 'SKIPPED'`],
    ["    try {\n      const intents =", `    let delay = intervalMs;
    try {
      monitor.begin(cursor.afterId('UNCLAIMED'));
      const intents =`],
    ["      if (!stopped) await scanPhase('UNCLAIMED', 100 - intents - free);",
      `      if (!stopped) {
        await scanPhase('UNCLAIMED', 100 - intents - free);
        if (!stopped) {
          const complete = cursor.afterId('UNCLAIMED') === null;
          const count = phase => operations.countDocuments({ tenantKey, 'lk1.unpaidCancellation.phase': phase });
          const openIntents = await count('INTENT');
          const openReviews = await count('REVIEW');
          process.stdout.write(JSON.stringify({ mode, ...monitor.report(complete, openIntents, openReviews) }) + '\\n');
          delay = complete ? 30_000 : 2_000;
        }
      }`],
    ['      if (!reportMongoFailure(error)) break;', '      monitor.interrupted();\n      if (!reportMongoFailure(error)) break;'],
    ['    await waitForNextCycle();\n  } while', '    await waitForNextCycle(delay);\n  } while'],
  ]);
}
