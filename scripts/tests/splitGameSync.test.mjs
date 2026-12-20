import test from 'node:test';
import assert from 'node:assert/strict';
import { digest, parseTargets, syncSplitGame } from '../lib/splitGameSync.mjs';

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const start = '2099-01-02T18:30:00+03:00';
const end = '2099-01-02T20:30:00+03:00';
const old = '2098-12-30T10:00:00.000Z';
function fixture(cancelled = false, offset = 0) {
  const exerciseId = id(10 + offset), studioId = id(20), gameId = 'pay_test' + offset;
  const t = { gameId, exerciseId, studioId, startTs: Date.parse(start), leaveDigest: null };
  const timeToIso = cancelled ? '2099-01-02T20:00:00+03:00' : end;
  const base = { exerciseId, vivaExerciseId: exerciseId, studioId, studioName: 'Питер',
    roomId: id(1), roomName: 'Корт №1', date: start.slice(0, 10), timeFrom: '18:30',
    timeTo: timeToIso.slice(11, 16), timeFromIso: start, timeToIso, startTs: t.startTs,
    endTs: Date.parse(timeToIso), bookingIds: [id(30)] };
  const payments = ['ORGANIZER', 'PARTICIPANT'].map((role, i) => ({
    role, bookingId: id(30 + i), clientId: id(40 + i), status: 'PAID', amount: 100,
  }));
  const sp = { enabled: true, mode: 'group_booking', status: 'ACTIVE', selectedPaymentMode: 'subscription',
    directionId: 4588, exerciseTypeId: 1613, vivaExerciseId: exerciseId, payments,
    organizerBookingId: id(30), bookingIds: [id(30), id(31)] };
  const g = { _id: gameId, id: gameId, tenantKey: null, source: 'padlhub_lk', createdByFlow: true,
    status: 'PAID', archived: false, settings: { payMode: 'split' }, payment: { paid: true, amount: 200 },
    metadata: { source: 'games_split_widget', exerciseId, vivaExerciseId: exerciseId, splitPayment: sp,
      bookingIds: [...sp.bookingIds] }, participants: [id(41)], organizerTransfers: [{ from: id(40) }],
    booking: { ...base, slotId: id(1) + '-18:30-195', durationMinutes: cancelled ? 90 : 120 },
    resultRosterSnapshot: { booking: { ...base }, bookingContext: { ...base }, players: [id(41)] } };
  const x = { id: exerciseId, studio: { id: studioId }, direction: { id: 4588 }, type: { id: 1613 },
    timeFrom: start, timeTo: end, room: cancelled ? { id: id(1), name: 'Корт №1' } : { id: id(9), name: 'Корт №9' },
    canceled: cancelled, clientsCount: cancelled ? 0 : 4, confirmedCount: cancelled ? 0 : 4 };
  const content = Array.from({ length: 5 }, (_, i) => ({ id: id(30 + i), client: { id: id(40 + i) },
    exerciseDate: start, exerciseDateTo: end, exerciseDuration: 'PT2H', isFamilyBooking: false,
    isCancelled: cancelled || !i, cancellationDate: cancelled || !i ? old : null }));
  const page = { number: 0, last: true, totalPages: 1, totalElements: 5, content };
  const op = { _id: 'leave', gameId, exerciseId, targetClientId: id(40), state: 'STARTED',
    updatedAt: old, claimLeaseUntil: old, recoveryAttempts: 20 };
  const lock = () => {
    g.membershipMutation = { operationKey: op._id, kind: 'LEAVE', targetId: id(40), startedAt: old };
    t.leaveDigest = digest(JSON.stringify([g.membershipMutation, op]));
  };
  const after = structuredClone(g);
  const writes = [], plans = [];
  const io = { now: () => Date.parse(end) + 3600000, apply: true, findLeave: async () => op,
    read: async path => path.includes('/bookings?') ? page : x, prepare: async () => {},
    preview: plan => plans.push(plan), reload: async () => after,
    update: async (filter, change, opts) => {
      writes.push({ filter, change, opts });
      Object.assign(after, structuredClone(g));
      for (const [k, v] of Object.entries(change.$set)) {
        const path = k.split('.'), field = path.pop();
        path.reduce((obj, key) => obj[key], after)[field] = v;
      }
    } };
  return { g, t, x, page, op, lock, io, writes, plans, after, run: () => syncSplitGame(g, t, io) };
}

test('complete cancellation archives and corrects duration, keeping financial and roster history', async () => {
  const f = fixture(true);
  f.io.apply = false;
  assert.equal(await f.run(), 'would_archive_duration');
  assert.equal(f.writes.length, 0);
  f.io.apply = true;
  f.io.approved = f.plans[0];
  assert.equal(await f.run(), 'synced_archive_duration');
  const { after: a, g, writes } = f;
  assert.equal(a.archived, true);
  assert.equal(a.status, 'CANCELLED');
  assert.equal(a.metadata.cancelledInViva, true);
  assert.equal(a.booking.durationMinutes, 120);
  for (const b of [a.booking, a.resultRosterSnapshot.booking, a.resultRosterSnapshot.bookingContext]) {
    assert.equal(b.timeToIso, end);
    assert.equal(b.endTs, Date.parse(end));
    assert.equal(b.timeTo, '20:30');
  }
  assert.deepEqual(a.metadata.splitPayment, g.metadata.splitPayment);
  for (const key of ['payment', 'participants', 'organizerTransfers']) assert.deepEqual(a[key], g[key]);
  assert.equal(await syncSplitGame(a, f.t, f.io), 'archived');
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].filter.$expr.$eq, ['$$ROOT', { $literal: g }]);
  assert.deepEqual(writes[0].opts, { upsert: false, writeConcern: { w: 'majority', j: true } });
});

test('organizer cancellation leaves four active seats, corrects court and keeps the expired leave', async () => {
  const f = fixture();
  f.lock();
  assert.equal(await f.run(), 'synced_court');
  const a = f.after;
  assert.deepEqual(a.membershipMutation, f.g.membershipMutation);
  assert.deepEqual(a.metadata, f.g.metadata);
  assert.equal(a.archived, false);
  assert.equal(a.status, 'PAID');
  assert.equal(a.booking.slotId, id(9) + '-18:30-195');
  assert.equal(a.resultRosterSnapshot.booking.roomName, 'Корт №9');
  assert.equal(a.resultRosterSnapshot.bookingContext.roomId, id(9));
  assert.equal(await syncSplitGame(a, f.t, f.io), 'current');
  assert.equal(f.writes.length, 1);
});

test('active duration change corrects end without repricing', async () => {
  const f = fixture();
  f.x.room = { id: id(1), name: 'Корт №1' };
  f.x.timeTo = '2099-01-02T20:00:00+03:00';
  for (const s of f.page.content) Object.assign(s, { exerciseDateTo: f.x.timeTo, exerciseDuration: 'PT1H30M' });
  assert.equal(await f.run(), 'synced_duration');
  assert.equal(f.after.booking.durationMinutes, 90);
  assert.deepEqual(f.after.payment, f.g.payment);
  assert.deepEqual(f.after.metadata, f.g.metadata);
});

test('ambiguous ownership, pending payment, partial roster, contradictory status or changed operation block writes', async () => {
  for (const alter of [
    f => { f.x.id = id(99); }, f => { f.g.tenantKey = 'other'; }, f => { f.g.booking.studioName = 'Завидово'; },
    f => { f.x.studio.id = id(99); }, f => { f.g.metadata.splitPayment.payments[0].status = 'PENDING'; },
    f => { f.page.content[1].client.id = id(99); }, f => { f.page.last = false; }, f => f.page.content.pop(),
    f => { f.page.content[3].id = id(30); }, f => { f.x.canceled = true; }, f => { f.x.timeFrom = end; },
    f => { f.g.result = {}; }, f => { f.lock(); delete f.g.membershipMutation; },
    f => { f.lock(); f.op.state = 'DONE'; }, f => { f.op.recoveryAttempts = 19; f.lock(); },
    f => { f.op.claimLeaseUntil = end; f.lock(); }, f => { f.lock(); f.io.prepare = () => { f.op.updatedAt = end; }; },
    f => { f.io.approved = 'wrong'; }, f => { f.io.read = () => { throw Error('timeout'); }; },
  ]) {
    const f = fixture();
    alter(f);
    await assert.rejects(f.run);
    assert.equal(f.writes.length, 0);
  }
});

test('no write when Viva drifts or cancelled exercise still has one active replacement', async () => {
  const f = fixture(true), read = f.io.read;
  let count = 0;
  f.io.read = path => ++count === 3 ? { ...f.x, room: { id: id(2), name: 'Корт №2' } } : read(path);
  await assert.rejects(f.run);
  Object.assign(f.page.content.at(-1), { isCancelled: false, cancellationDate: null });
  f.x.clientsCount = f.x.confirmedCount = 1;
  await assert.rejects(f.run);
  assert.equal(f.writes.length, 0);
});

test('conflict and lost acknowledgement use readback and never repeat an update', async () => {
  for (const applied of [true, false]) {
    const f = fixture(), update = f.io.update;
    let attempts = 0;
    f.io.update = async (...args) => { attempts++; if (applied) await update(...args); throw Error('lost'); };
    assert.equal(await f.run(), applied ? 'synced_court' : 'conflict');
    assert.equal(attempts, 1);
  }
});

test('scope is a pinned pair of unique game and exercise IDs in one studio', () => {
  const pair = [fixture(true).t, fixture(false, 1).t];
  const check = (v, raw = JSON.stringify(v)) => parseTargets(raw, digest(raw));
  assert.deepEqual(check(pair), pair);
  assert.throws(() => parseTargets(JSON.stringify(pair), 'bad'));
  for (const value of [[pair[0]], [...pair, pair[0]], [pair[0], pair[0]], [pair[0], { ...pair[1], studioId: id(9) }]]) {
    assert.throws(() => check(value));
  }
});
