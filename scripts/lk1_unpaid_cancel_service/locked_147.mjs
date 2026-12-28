import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const guard = 'lib/lk1LiveGatewayGuard.mjs';
const logic = 'lib/lk1UnpaidBookingCancellation.mjs';
const approved = {
  'run_lk1_unpaid_booking_cancellation.mjs': 'f7bafc1d343c916dff40e281b6fdad999c15036f95b01af7fd9b1865e66b87b6',
  'lib/lk1UnpaidScanCursor.mjs': '519980a9b528622ad92d2854adafba88c8fc968897e54e5e02ba4102578395ea',
  'lib/lk1FreeCancellationWorker.mjs': 'aa568bf5ddade56d4fccae74f6637ef297240eddb5cec9ef10475b077ec296d4'
};
const flow = 'fd2a022b881ddd94456ad67446e0e0dece173030f628ec5c266592b32bc586d4';
const gateway = 'b2cd15c77ceeab81ff17ce33a6d67a9c5ec8b499f543c2018ab8bb369c2c36f4';

// Preserve the historical 147 and Orbit builds. Only the closed 147 source
// preimage may receive the final payment read and the reviewed graph pair.
export function bindLocked147(payload, files) {
  const reference = JSON.parse(readFileSync(new URL('./deployed_147/reference.json', import.meta.url)));
  if (!isDeepStrictEqual(files, { ...reference.files, ...approved })) throw Error('LOCKED_147_SOURCE_DRIFT');
  if (payload.size !== Object.keys(files).length
    || [...payload].some(([file, bytes]) => digest(bytes) !== files[file])) throw Error('LOCKED_147_BYTES_DRIFT');
  function bind(file, source) {
    const bytes = Buffer.from(source);
    if (digest(bytes) === files[file]) throw Error('LOCKED_147_ANCHOR_MISSING');
    payload.set(file, bytes);
    files[file] = digest(bytes);
  }
  bind(guard, payload.get(guard).toString()
    .replace(/(LK1_UNPAID_FLOW_SHA256 = ')[a-f0-9]{64}/, '$1' + flow)
    .replace(/(LK1_UNPAID_GATEWAY_SHA256 = ')[a-f0-9]{64}/, '$1' + gateway));
  if (files[guard] !== '2294b65101419a055ed816802cad8a6f66b64af0a4d19145eb849b7a0feedd12') {
    throw Error('LOCKED_147_GUARD_DRIFT');
  }
  const anchor = '  if (iso(op.lk1.target.startsAt) <= iso(now())) {';
  const paymentCheck = [
    '  const beforeCancel = classifyLk1Transaction(op, await provider.readTransaction(op), now());',
    "  if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };",
    "  if (beforeCancel.reason !== 'DUE') return markReview(op, operations, attemptedAt, beforeCancel.reason, now, shouldStop);",
    anchor,
  ].join('\n');
  const source = payload.get(logic).toString();
  if (source.split(anchor).length !== 2) throw Error('LOCKED_147_PAYMENT_ANCHOR');
  bind(logic, source.replace(anchor, paymentCheck));
}
