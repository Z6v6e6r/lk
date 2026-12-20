import { BSON } from 'mongodb';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const requireMatch = condition => { if (!condition) throw Error('unverified'); };
export const digest = data => createHash('sha256').update(data).digest('hex');

export function parseTargets(raw, pin) {
  requireMatch(digest(raw) === pin);
  const rows = JSON.parse(raw);
  requireMatch(Array.isArray(rows) && rows.length === 2);
  for (const t of rows) {
    requireMatch(typeof t.gameId === 'string' && /^pay_[\w-]+$/.test(t.gameId)
      && uuid(t.exerciseId) && uuid(t.studioId) && t.studioId === rows[0].studioId
      && Number.isSafeInteger(t.startTs) && (t.leaveDigest === null || /^[a-f0-9]{64}$/.test(t.leaveDigest)));
  }
  requireMatch(rows[0].gameId !== rows[1].gameId && rows[0].exerciseId !== rows[1].exerciseId);
  return rows;
}

function checkGame(g, t) {
  const b = g.booking, m = g.metadata, sp = m.splitPayment;
  requireMatch(g.id === t.gameId && g.tenantKey === null && g.source === 'padlhub_lk' && g.createdByFlow === true
    && g.status === 'PAID' && g.archived === false && !g.result && g.payment.paid === true
    && !Object.hasOwn(g, 'revision') && !m.cancelledInViva && !m.cancellationReconciliation
    && g.settings.payMode === 'split' && m.source === 'games_split_widget'
    && sp.enabled === true && sp.mode === 'group_booking' && sp.status === 'ACTIVE'
    && sp.selectedPaymentMode === 'subscription' && sp.directionId === 4588 && sp.exerciseTypeId === 1613);
  requireMatch([b.exerciseId, b.vivaExerciseId, m.exerciseId, m.vivaExerciseId, sp.vivaExerciseId]
    .every(id => id === t.exerciseId) && (sp.exerciseId == null || sp.exerciseId === t.exerciseId)
    && b.studioId === t.studioId && b.studioName === 'Питер' && b.startTs === t.startTs
    && b.startTs === Date.parse(b.timeFromIso) && b.endTs === Date.parse(b.timeToIso)
    && b.timeFromIso === b.date + 'T' + b.timeFrom + ':00+03:00'
    && b.timeToIso === b.date + 'T' + b.timeTo + ':00+03:00'
    && b.durationMinutes === (b.endTs - b.startTs) / 60000 && uuid(b.roomId)
    && b.slotId.startsWith(b.roomId + '-' + b.timeFrom + '-') && /^\d+$/.test(b.slotId.split('-').at(-1)));
  for (const copy of [g.resultRosterSnapshot.booking, g.resultRosterSnapshot.bookingContext]) {
    requireMatch(['exerciseId', 'vivaExerciseId', 'studioId', 'roomId', 'roomName', 'date', 'timeFrom',
      'timeTo', 'timeFromIso', 'timeToIso', 'startTs', 'endTs'].every(key => copy[key] === b[key]));
  }
}

async function observe(g, t, read) {
  const base = '/api/v1/exercises/' + t.exerciseId;
  const x = await read(base);
  const endTs = Date.parse(x.timeTo);
  const minutes = (endTs - t.startTs) / 60000;
  requireMatch(x.id === t.exerciseId && x.studio.id === t.studioId && x.direction.id === 4588 && x.type.id === 1613
    && typeof x.canceled === 'boolean' && x.timeFrom === g.booking.timeFromIso
    && x.timeTo.startsWith(g.booking.date + 'T') && /T\d\d:\d\d:00\+03:00$/.test(x.timeTo)
    && Number.isInteger(minutes) && minutes > 0 && minutes <= 360
    && uuid(x.room.id) && /^Корт №\s?\d{1,2}$/.test(x.room.name));
  const page = await read(base + '/bookings?showCancelled=true&size=200&page=0');
  const seats = page.content;
  requireMatch(page.last === true && page.number === 0 && page.totalPages === 1 && Array.isArray(seats)
    && page.totalElements === seats.length && seats.length > 0 && seats.length <= 200);
  const byId = new Map();
  for (const s of seats) {
    const duration = /^PT(?:(\d+)H)?(?:(\d+)M)?$/.exec(s.exerciseDuration);
    requireMatch(uuid(s.id) && !byId.has(s.id) && typeof s.client.id === 'string' && s.client.id
      && (s.exerciseId == null || s.exerciseId === t.exerciseId) && s.isFamilyBooking === false
      && s.exerciseDate === x.timeFrom && s.exerciseDateTo === x.timeTo && duration
      && Number(duration[1] || 0) * 60 + Number(duration[2] || 0) === minutes
      && (s.isCancelled === true ? Number.isFinite(Date.parse(s.cancellationDate))
        : s.isCancelled === false && s.cancellationDate === null));
    byId.set(s.id, s);
  }
  const sp = g.metadata.splitPayment;
  requireMatch([g.booking.bookingIds, g.metadata.bookingIds, sp.bookingIds].every(ids =>
    Array.isArray(ids) && ids.length && ids.every(id => byId.has(id)))
    && g.booking.bookingIds.includes(sp.organizerBookingId)
    && sp.payments.filter(p => p.role === 'ORGANIZER').length === 1
    && sp.payments.every(p => ['LEFT', 'PAID', 'EXPIRED'].includes(p.status)
      && (p.role === 'ORGANIZER') === (p.bookingId === sp.organizerBookingId)
      && byId.has(p.bookingId) && byId.get(p.bookingId).client.id === p.clientId));
  const active = seats.filter(s => !s.isCancelled);
  // A transferred or departed organizer is not evidence that the game was cancelled.
  requireMatch(x.clientsCount === active.length && x.confirmedCount === active.length
    && (x.canceled ? active.length === 0 : sp.payments.some(p =>
      p.status === 'PAID' && !byId.get(p.bookingId).isCancelled)));
  return { cancelled: x.canceled, roomId: x.room.id, roomName: x.room.name, endTs, minutes, timeToIso: x.timeTo,
    roster: seats.map(s => [s.id, s.client.id, s.isCancelled, s.cancellationDate]).sort() };
}

async function checkLeave(g, t, state, { findLeave, now }) {
  if (!Object.hasOwn(g, 'membershipMutation')) {
    requireMatch(t.leaveDigest === null);
    return;
  }
  // Only an already finished game with the exact inspected dormant operation
  // may receive a court correction. Never take over, clear or replay the leave.
  const lock = g.membershipMutation;
  requireMatch(t.leaveDigest && lock.kind === 'LEAVE' && typeof lock.operationKey === 'string'
    && !state.cancelled && state.endTs === g.booking.endTs && state.endTs < now());
  const op = await findLeave(lock.operationKey);
  const cutoff = now() - 86400000;
  requireMatch(digest(JSON.stringify([lock, op])) === t.leaveDigest && op._id === lock.operationKey
    && op.state === 'STARTED' && op.recoveryAttempts === 20 && op.exerciseId === t.exerciseId && op.gameId === t.gameId
    && op.targetClientId === lock.targetId && Date.parse(lock.startedAt) < cutoff
    && Date.parse(op.updatedAt) < cutoff && Date.parse(op.claimLeaseUntil) < cutoff);
}

export async function syncSplitGame(g, t, io) {
  if (g.id === t.gameId && g.archived === true && g.status === 'CANCELLED'
    && g.metadata.cancelledInViva === true) return 'archived';
  checkGame(g, t);
  const started = io.now();
  const state = await observe(g, t, io.read);
  const b = g.booking;
  const court = state.roomId !== b.roomId || state.roomName !== b.roomName;
  const duration = state.endTs !== b.endTs;
  if (!state.cancelled && !court && !duration) return 'current';
  await checkLeave(g, t, state, io);
  requireMatch(isDeepStrictEqual(state, await observe(g, t, io.read)));
  const set = { updatedAt: new Date(io.now()).toISOString() };
  const shared = {};
  if (court) {
    Object.assign(shared, { roomId: state.roomId, roomName: state.roomName });
    set['booking.slotId'] = state.roomId + b.slotId.slice(b.roomId.length);
  }
  if (duration) {
    Object.assign(shared, { timeTo: state.timeToIso.slice(11, 16), timeToIso: state.timeToIso, endTs: state.endTs });
    set['booking.durationMinutes'] = state.minutes;
  }
  for (const prefix of ['booking', 'resultRosterSnapshot.booking', 'resultRosterSnapshot.bookingContext']) {
    for (const [k, v] of Object.entries(shared)) set[prefix + '.' + k] = v;
  }
  if (state.cancelled) Object.assign(set, { status: 'CANCELLED', archived: true, 'metadata.cancelledInViva': true });
  const action = [state.cancelled && 'archive', duration && 'duration', court && 'court'].filter(Boolean).join('_');
  const plan = digest(JSON.stringify([digest(BSON.serialize(g)), state, action]));
  if (io.approved !== undefined) requireMatch(io.approved === plan);
  if (!io.apply) {
    io.preview?.(plan);
    return 'would_' + action;
  }
  const expected = { ...g };
  for (const [path, value] of Object.entries(set)) {
    const keys = path.split('.');
    const leaf = keys.pop();
    let obj = expected;
    for (const key of keys) obj = obj[key] = { ...obj[key] };
    obj[leaf] = value;
  }
  await io.prepare(g);
  await checkLeave(g, t, state, io);
  requireMatch(io.now() - started < 30000);
  const filter = { _id: g._id, id: t.gameId, $expr: { $eq: ['$$ROOT', { $literal: g }] } };
  try {
    await io.update(filter, { $set: set }, { upsert: false, writeConcern: { w: 'majority', j: true } });
  } catch { /* Lost acknowledgement: read back once, never replay here. */ }
  if (!isDeepStrictEqual(await io.reload(g._id), expected)) return 'conflict';
  try { await checkLeave(g, t, state, io); } catch { return 'conflict'; }
  return 'synced_' + action;
}
