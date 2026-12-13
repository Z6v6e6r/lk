import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { bindBookingV2Worker, prepareBookingV2Profiles } from '../lk1_unpaid_cancel_service/booking_v2_147.mjs';
import { bindGameSeatWorker } from '../lk1_unpaid_cancel_service/game_seat_147.mjs';
import { bindGroupTrainingWorker } from '../lk1_unpaid_cancel_service/group_training_147.mjs';

const guard = 'lib/lk1LiveGatewayGuard.mjs';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

test('Booking V2 uses the reviewed worker guard and rejects the wrong predecessor or a repeat', () => {
  const initial = readFileSync(new URL('../lib/lk1LiveGatewayGuard.mjs', import.meta.url), 'utf8')
    .replace('da92d76f5b679034f70be9b36d6ac8ff60b3f203a3ebafafdca102e425c7a405',
      '250d63a1337b7c155c277cad6580f8c57527473c4fb47ad1201ea35cbb79f494')
    .replace('4c004bd49a37ef75f4751e9d82d7d2554c8ca0aba4916b284c5d6161a4bbae13',
      '5aac02758bff01087d634e0126604e17670d143f0dfe7f0cd6fb549542fc434c');
  const payload = new Map([[guard, Buffer.from(initial)]]);
  const files = { [guard]: sha(initial) };
  assert.throws(() => bindBookingV2Worker(payload, files), /WORKER_PREIMAGE/);
  bindGroupTrainingWorker(payload, files);
  bindGameSeatWorker(payload, files);
  assert.throws(() => bindBookingV2Worker(payload, {}), /WORKER_PREIMAGE/);
  bindBookingV2Worker(payload, files);
  assert.equal(sha(payload.get(guard)), '351a18fc9b68e176dfa34ce39796a31ef29fb02492f8b6b3769d2a19ce27d92e');
  assert.equal(files[guard], sha(payload.get(guard)));
  assert.throws(() => bindBookingV2Worker(payload, files), /WORKER_PREIMAGE/);
  assert.throws(() => prepareBookingV2Profiles(Buffer.from('unreviewed')), /SELECTOR_PREIMAGE/);
});

test('selector retains the exact inverse and rejects even byte-only graph drift',
  { skip: !process.env.BOOKING_V2_PRIVATE_FIXTURES }, async () => {
    const dir = process.env.BOOKING_V2_PRIVATE_FIXTURES;
    const selector = readFileSync(dir + '/selector-original.cjs');
    const live = readFileSync(dir + '/live/input/source.flow.json');
    const { composeResidencySequentialCheckout } = await import('../patch_nodered_residency_sequential_checkout.mjs');
    const { candidateBytes, contract } = composeResidencySequentialCheckout(live);
    const { forward, rollback } = prepareBookingV2Profiles(selector, live, candidateBytes);
    assert.ok(rollback.equals(selector));
    assert.ok(forward.includes(contract.sourceSha256) && forward.includes(contract.candidateSha256));
    assert.throws(() => prepareBookingV2Profiles(forward, live, candidateBytes), /SELECTOR_PREIMAGE/);
    assert.throws(() => prepareBookingV2Profiles(selector, live, Buffer.concat([candidateBytes, Buffer.from('\n')])), /GRAPH_DRIFT/);
    assert.throws(() => prepareBookingV2Profiles(selector, candidateBytes, live), /GRAPH_DRIFT/);
  });
