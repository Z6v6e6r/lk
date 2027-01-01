import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const visitCancellationPins = {
  flow: 'f0bbe1300074662008d52e0f46a88001da61bf8bc8115d735856839d2d97571d',
  gateway: 'bf2914f2107190f8799062a8defcf15e5a7b3b99fc95536c1790c299de692a1e',
};

export const orbitVivaPins = {
  flow: 'c0a79e653b6a5fda157b26c37ff1a8d1ef8fa0206689b71041cb9ab0528884f4',
  gateway: '871da7e374f458943a0cde72acb42b2f295a4cf25710e850fd38fb709365e881',
};
const digest = value => createHash('sha256').update(value).digest('hex');
const logic = 'lib/lk1UnpaidBookingCancellation.mjs';
const product = '0812fb95-970a-43ad-8475-eb3c1f48f5dd';

// Explicit opt-in only. Keep the existing future scan, locks, recovery for
// zero-visit bookings and FREE job handling. A mixed booking must never fall
// through to the ordinary refundMethod NONE path.
export function bindOrbitViva147(payload, files) {
  // Only extend the reviewed visit-cancellation profile. Do not downgrade its refund logic.
  if (digest(payload.get('lib/lk1FreeCancellation.mjs')) !== '21eea2c24e2342b41fa5c21fe73277e1b37f45bf26e445d694d52a5399eb9bbf'
    || digest(payload.get('lib/lk1LiveGatewayGuard.mjs')) !== '7c0f59b7a33a955f2ee03a3cf2b26e2f121409647c7dea9bd6447d099dad844f') {
    throw Error('ORBIT_VISIT_CANCEL_PROFILE_DRIFT');
  }
  const orbit = readFileSync(new URL('../lib/lk1UnpaidBookingCancellation.mjs', import.meta.url), 'utf8');
  if (digest(orbit) !== '5708dfd1d1b162c62dee8b95d20e0deee4783d065344fb4156b28ada0fc7b215'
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
  edit('lib/lk1LiveGatewayGuard.mjs', [[visitCancellationPins.flow, orbitVivaPins.flow], [visitCancellationPins.gateway, orbitVivaPins.gateway]]);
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
