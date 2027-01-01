import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { bindFuture147, futurePins } from './future_147.mjs';

export const orbitVivaPins = {
  flow: '24a8e6d4cef6f00d73ca818caf1a9d4b0916618aab78a681f001be973af9cd71',
  gateway: 'eb1c9f7a449cfd2c48823a8d451adcb0deff857dc0a5879ba21e6cb5657f5e82',
};
const digest = value => createHash('sha256').update(value).digest('hex');
const logic = 'lib/lk1UnpaidBookingCancellation.mjs';
const product = '0812fb95-970a-43ad-8475-eb3c1f48f5dd';

// Explicit opt-in only. Keep the existing future scan, locks, recovery for
// zero-visit bookings and FREE job handling. A mixed booking must never fall
// through to the ordinary refundMethod NONE path.
export function bindOrbitViva147(payload, files) {
  bindFuture147(payload, files);
  const orbit = readFileSync(new URL('../lib/lk1UnpaidBookingCancellation.mjs', import.meta.url), 'utf8');
  if (digest(orbit) !== '79cac7d6306bc7550f1a3a0c33efd44b5cdb74ac1e18b6373be3ffce3a3913bb'
    || digest(payload.get(logic)) !== '5daa1477693186760b10fd82c4864abf9b3bad61b78f946b737745df1e0d7ca9') {
    throw Error('ORBIT_VISIT_WORKER_DRIFT');
  }
  function edit(file, changes) {
    let source = payload.get(file).toString();
    for (const [before, after] of changes) {
      if (source.split(before).length !== 2) throw Error('ORBIT_WORKER_ANCHOR_' + file);
      source = source.replace(before, () => after);
    }
    const bytes = Buffer.from(source);
    payload.set(file, bytes);
    files[file] = digest(bytes);
  }
  edit('lib/lk1LiveGatewayGuard.mjs', [[futurePins.flow, orbitVivaPins.flow], [futurePins.gateway, orbitVivaPins.gateway]]);
  // Keep the installed file set and isolate the two audited implementations.
  const imports = orbit.match(/^import .*;$/gm).join('\n');
  const body = orbit.replace(/^import .*;$/gm, '').replace(/^export /gm, '');
  const isolated = `${imports}
export const orbitVisitWorker = (() => {
${body}
  return {
    provider: createLk1VivaCancellationProvider,
    reconcile(options) {
      if (options.op?.lk1?.target?.orbitVisitOffered !== true || !isOrbitVisitWithSurcharge(options.op)) {
        return { state: 'SKIPPED', reason: 'ORBIT_SURCHARGE_UNVERIFIED' };
      }
      return reconcileLk1UnpaidBooking(options);
    },
  };
})();
`;
  const scan = "    'lk1.decision.subscriptionVisitCount': 0,";
  edit(logic, [[scan, `    $and: [{ $or: [
      { 'lk1.decision.subscriptionVisitCount': 0 },
      { 'lk1.rule.productId': '${product}', 'lk1.target.orbitVisitOffered': true,
        'lk1.decision.subscriptionVisitCount': 1, 'lk1.decision.benefit.kind': 'PARTIAL_PRICE_PERCENT_DISCOUNT' }
    ] }],`],
  ['export function buildLk1UnpaidScanQuery', isolated + '\nexport function buildLk1UnpaidScanQuery']]);
  const ordinary = ': await visitFuture({ op, operations, provider, cohortFrom: cutoffIso, mode, shouldStop }, monitor.observe);';
  edit('run_lk1_unpaid_booking_cancellation.mjs', [
    ['import { createLk1VivaCancellationProvider,', 'import { orbitVisitWorker, createLk1VivaCancellationProvider,'],
    ['  const monitor = scanMonitor();', '  const orbitProvider = orbitVisitWorker.provider({ token });\n  const monitor = scanMonitor();'],
    [ordinary, `: op.lk1?.decision?.subscriptionVisitCount === 1
              ? await orbitVisitWorker.reconcile({ op, operations, provider: orbitProvider, cohortFrom: cutoffIso, mode, shouldStop })
              ${ordinary}`],
  ]);
}
