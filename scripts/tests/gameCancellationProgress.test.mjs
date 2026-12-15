import test from 'node:test';
import assert from 'node:assert/strict';
import { observeCancellation, checkingCancellation, bookingCancelled, seatPending,
  seatReleased, sessionChanged, unknownOutcome } from '../../src/components/games/gameCancellationProgress.ts';

function response() {
  return { status: 200, error: null, data: { ok: true, dryRun: false, processed: 1, cancelled: 1, withVivaErrors: 0,
    items: [{ gameId: 'game', mode: 'GAME_CLEANUP', dryRun: false, cancelledInLk: true, exerciseCancelled: true,
      exerciseId: 'exercise', blockLocalMutation: false, withVivaErrors: false, refundMethod: 'SERVICE',
      bookingIds: ['booking'], bookingSuccessCount: 1, bookingFailedCount: 0,
      gameSeatReceipt: { state: 'RELEASED', bookingId: 'booking', visitReturnVerified: false } }] } };
}
const proof = { data: { bookingId: 'booking', state: 'cancelled', record: { id: 'booking', isCancelled: true } } };
function setup(t, read = async () => proof) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = { current: true, messages: [], reads: 0, releases: 0 };
  const current = () => f.current;
  f.finish = observeCancellation('game', 'booking', current, (id, opts) => {
    assert.equal(opts.sessionCurrent, current);
    assert.deepEqual([id, opts.attempts], ['booking', 1]);
    f.reads++;
    return read();
  }, async (id, guard) => {
    assert.equal(guard, current);
    f.releases++;
    return { status: 200, data: { ok: true, bookingId: id, state: 'RELEASED' } };
  }, m => f.messages.push(m));
  return f;
}
const flush = () => new Promise(resolve => setImmediate(resolve));
test('at 3s the dialog becomes dismissible, only a positive read confirms the booking', async t => {
  const f = setup(t);
  t.mock.timers.tick(2999);
  assert.deepEqual(f.messages, []);
  t.mock.timers.tick(1);
  assert.deepEqual(f.messages, [checkingCancellation]);
  await flush();
  assert.equal(f.messages.at(-1), bookingCancelled);
  assert.equal(await f.finish(response()), seatReleased);
  assert.deepEqual([f.reads, f.releases], [1, 0]);
});
test('early receipt still checks the booking once and never repeats release', async t => {
  const f = setup(t);
  assert.equal(await f.finish(response()), seatReleased);
  t.mock.timers.tick(4000);
  assert.deepEqual(f.messages, [seatPending]);
  assert.deepEqual([f.reads, f.releases], [1, 0]);
});
for (const variant of ['old', 'wrong booking', 'no state', 'wrong state']) {
  test('checked fallback for ' + variant, async t => {
    const f = setup(t), res = response(), item = res.data.items[0];
    if (variant === 'old') delete item.gameSeatReceipt;
    if (variant === 'wrong booking') item.gameSeatReceipt.bookingId = 'other';
    if (variant === 'no state') delete item.gameSeatReceipt.state;
    if (variant === 'wrong state') item.gameSeatReceipt.state = 'PENDING';
    assert.equal(await f.finish(res), seatReleased);
    assert.equal(f.releases, 1);
  });
}
test('partial, ambiguous, failed and lost responses cannot release or invite a repeat', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const change of [r => r.status = 202, r => r.data.dryRun = true, r => r.data.ok = false,
    r => r.data.items.push(r.data.items[0]), r => r.data.items[0].gameId = 'other',
    r => r.data.items[0].bookingIds = ['other'], r => r.data.items[0].withVivaErrors = true,
    r => r.data.items[0].exerciseCancelled = false, r => r.data.items[0].bookingFailedCount = 1, null]) {
    const res = response();
    change?.(res);
    const finish = observeCancellation('game', 'booking', () => true, assert.fail, assert.fail, assert.fail);
    assert.equal(await finish(change ? res : null), unknownOutcome);
  }
});
test('late or contradictory reads never attest a credit or overwrite the result', async t => {
  let complete;
  const f = setup(t, () => new Promise(resolve => { complete = resolve; }));
  t.mock.timers.tick(3000);
  const pending = f.finish(response());
  complete({ data: { state: 'active' } });
  assert.match(await pending, /требуют проверки/);
  assert.deepEqual(f.messages, [checkingCancellation, seatPending]);
  assert.equal(f.releases, 0);
});
test('changed session stops both delayed reads and the release fallback', async t => {
  const f = setup(t), res = response();
  delete res.data.items[0].gameSeatReceipt;
  f.current = false;
  t.mock.timers.tick(3000);
  assert.equal(await f.finish(res), sessionChanged);
  assert.deepEqual([f.reads, f.releases], [0, 0]);
});
