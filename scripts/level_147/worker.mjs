import { once } from './compose.mjs';

// The live worker already runs ENFORCE_NEW. Installing LEVEL must not silently
// start cancellations for Orbit visits. Recovery of existing INTENTs stays in
// its own scan ahead of new rows, including after a later Orbit rollback.
export function preserveCohort(runner) {
  const marker = '          return operations.find(query).sort({ _id: 1 }).limit(limit).toArray();';
  const visit = '        visit: async op => {';
  const restricted = once(runner, marker, `          if (phase === 'UNCLAIMED') query['lk1.decision.subscriptionVisitCount'] = 0;
` + marker);
  return once(restricted, visit, visit + `
          const visitCount = op.lk1?.decision?.subscriptionVisitCount;
          if (phase === 'UNCLAIMED' && visitCount !== 0) return;
          if (phase === 'INTENT' && visitCount !== 0) {
            const prior = op.lk1?.unpaidCancellation;
            if (visitCount !== 1 || prior?.phase !== 'INTENT' || typeof prior.dispatchAt !== 'string'
              || !Number.isFinite(Date.parse(prior.dispatchAt))) {
              process.stdout.write(JSON.stringify({ operation: label(op._id), state: 'PRECHECK_REQUIRED',
                reason: 'ORBIT_ORIGINAL_DISPATCH_UNPROVEN' }) + '\\n');
              return;
            }
          }`);
}

// #614 permits a blank cursor on first provision. On 147 we are replacing
// an existing process. Losing the override must never select the old default.
export function requireHandoffCursor(file, source) {
  if (file === 'lib/lk1UnpaidScanCursor.mjs') {
    const signature = 'openLk1UnpaidScanCursor({ file, tenantKey, cohortFrom })';
    const adapted = once(source, signature, 'openLk1UnpaidScanCursor({ file, tenantKey, cohortFrom, resumeOnly = false })');
    const complete = once(adapted, 'saved.freeCancelAfterId !== undefined &&',
      '(resumeOnly || saved.freeCancelAfterId !== undefined) &&');
    return once(complete, "if (error?.code !== 'ENOENT') throw error;",
      "if (resumeOnly || error?.code !== 'ENOENT') throw error;");
  }
  if (file !== 'run_lk1_unpaid_booking_cancellation.mjs') throw Error('LEVEL_HANDOFF_FILE_INVALID');
  const original = "const cursorFile = process.env.LK1_UNPAID_CANCEL_CURSOR_FILE || '/var/lib/padlhub-lk1-unpaid-cancel/scan-cursor.json';";
  const pinned = once(source, original, String.raw`const cursorFile = process.env.LK1_UNPAID_CANCEL_CURSOR_FILE;
if (!cursorFile || !process.env.STATE_DIRECTORY ||
    cursorFile !== process.env.STATE_DIRECTORY + '/scan-cursor-recovery-2026-11-11T10-54-48-077Z.json') {
  process.stdout.write(JSON.stringify({ state: 'STOPPED', reason: 'SCAN_CURSOR_PATH_DRIFT' }) + '\n');
  process.exit(78);
}`);
  return once(pinned, 'file: cursorFile,', 'file: cursorFile, resumeOnly: true,');
}
