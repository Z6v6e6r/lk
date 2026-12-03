import { residencyCreateSelection } from "./residency-create-target.mjs";
import { readResidencyCourtPriceRubles } from "./residency-court-price.mjs";

const MINUTE = 60_000;
const MOSCOW = 180 * MINUTE;
const record = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const moscowParts = time => new Date(time + MOSCOW).toISOString();
const localTime = /^\d{2}:\d{2}(?::00)?$/;

function agreed(values, shape = value => value) {
  const present = values.filter(value => value != null);
  const items = present.map(shape);
  return items.length > 0 && items.every(value => value !== null && value === items[0]) ? items[0] : null;
}

function readStartEnd(values, date, closingDate = null) {
  return agreed(values, value => {
    if (typeof value !== "string") return null;
    const clockDate = closingDate && /^00:00(?::00)?$/.test(value) ? closingDate : date;
    const scoped = localTime.test(value) && clockDate
      ? clockDate + "T" + (value.length === 5 ? value + ":00" : value) + "+03:00" : value;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00(?:\.000)?(?:Z|[+-]\d{2}:\d{2})$/.test(scoped)) return null;
    const parsed = Date.parse(scoped);
    return Number.isFinite(parsed) ? parsed : null;
  });
}

function slotList(body) {
  if (Array.isArray(body)) return body.length <= 1000 && body.every(record) ? body : null;
  if (!record(body)) return null;
  const lists = ["timeslots", "slots", "content"].filter(key => Array.isArray(body[key]));
  if (lists.length !== 1) return null;
  const rows = body[lists[0]];
  if (rows.length > 1000 || !rows.every(record) || body.complete === false || body.last === false || body.hasNext === true) return null;
  if (lists[0] === "content" || "number" in body || "totalPages" in body || "totalElements" in body) {
    if (body.number !== 0 || body.last !== true || body.totalElements !== rows.length || ![0, 1].includes(body.totalPages)) return null;
  }
  return rows;
}

function room(row) {
  return agreed([row.roomId, row.resourceId, row.courtId, row.room?.id, row.resource?.id, row.masterServiceRoom?.id]);
}

function exactServices(row, ids) {
  const expected = JSON.stringify(ids);
  const aliases = [row.subServiceIds, row.subServiceId == null ? null : [row.subServiceId]].filter(value => value != null);
  return aliases.length > 0 && aliases.every(value => Array.isArray(value) && JSON.stringify([...value].sort()) === expected);
}

function scopedProviderWindow(body, selection, startsAt, endsAt) {
  const trainers = body?.byTrainer;
  const groups = trainers?.NO_TRAINER?.slots;
  if (!record(trainers) || Object.keys(trainers).join(",") !== "NO_TRAINER"
    || !Array.isArray(groups) || groups.length > 1000
    || !groups.every(group => Array.isArray(group) && group.length <= 1000 && group.every(record))) return false;
  if (groups.reduce((count, group) => count + group.length, 0) > 1000) return false;
  const rows = groups.flat();
  if (rows.some(row => room(row) === null)) return false;
  const cellDuration = 30 * MINUTE;
  if ((endsAt - startsAt) % cellDuration !== 0) return false;
  const selectedRows = rows.filter(row => room(row) === selection.roomId).map(row => ({
    row, start: readStartEnd([row.timeFrom, row.startTime, row.startsAt, row.time], null),
    end: readStartEnd([row.timeTo, row.endTime, row.endsAt], null),
  }));
  if (selectedRows.some(({ start, end }) => start === null || end === null || end <= start)) return false;
  const windowRows = selectedRows.filter(({ start, end }) => start < endsAt && end > startsAt);
  if (windowRows.length !== (endsAt - startsAt) / cellDuration) return false;
  windowRows.sort((left, right) => left.start - right.start);
  return windowRows.every(({ row, start, end }, index) => {
    const duration = typeof row.availableDuration === "string" && /^PT(?:(\d{1,2})H)?(?:(\d{1,2})M)?$/.exec(row.availableDuration);
    const minutes = duration && Number(duration[1] ?? 0) * 60 + Number(duration[2] ?? 0);
    const available = [row.available, row.isAvailable].filter(value => value != null);
    const agrees = available.every(value => value === true) && (row.booked == null || row.booked === false);
    return start === startsAt + index * cellDuration && end === start + cellDuration
      && row.studioId === selection.stationId && row.roomPartGroupId === null && row.trainerId === null
      && exactServices(row, selection.subServiceIds) && Boolean(minutes) && minutes >= (endsAt - start) / MINUTE && agrees;
  });
}

export async function resolveResidencyCreateSlot(raw, sources, now) {
  const selection = residencyCreateSelection(raw);
  if (!selection) return { state: "UNKNOWN" };
  const startsAt = Date.parse(selection.startsAt);
  const endsAt = startsAt + selection.durationMinutes * MINUTE;
  const date = selection.startsAt.slice(0, 10);
  const fromTime = selection.startsAt.slice(11, 16);
  const localEnd = moscowParts(endsAt);
  const endDate = localEnd.slice(0, 10);
  const toTime = localEnd.slice(11, 16);
  const closesAtMidnight = endDate !== date && toTime === "00:00";
  const cutoffAt = startsAt - 30 * MINUTE;
  if ((endDate !== date && !closesAtMidnight) || now() > cutoffAt) return { state: "UNAVAILABLE" };
  const holder = await sources.profile();
  const court = await sources.room(selection);
  if (!record(court) || agreed([court.id, court.roomId]) !== selection.roomId
    || agreed([court.studioId, court.stationId, court.studio?.id]) !== selection.stationId
    || court.archived === true || court.disabled === true) return { state: "UNKNOWN" };
  const rawSlots = await sources.timeslots(selection, date);
  if (record(rawSlots) && Object.hasOwn(rawSlots, "byTrainer")) {
    // A positive exact window can be established from its row. This envelope
    // has no completion marker, so absence can never prove unavailability.
    if (!scopedProviderWindow(rawSlots, selection, startsAt, endsAt)) return { state: "UNKNOWN" };
  } else {
    const rows = slotList(rawSlots);
    if (!rows) return { state: "UNKNOWN" };
    const guaranteedComplete = record(rawSlots) && (rawSlots.complete === true
      || rawSlots.number === 0 && rawSlots.last === true && rawSlots.totalElements === rows.length);
    const relevant = rows.filter(row => room(row) === selection.roomId);
    const observations = relevant.map(row => {
      const rowDate = row.date ?? null;
      const start = readStartEnd([row.timeFrom, row.startTime, row.startsAt, row.time], rowDate);
      // Viva prices the closing slot on the start day and may return its end as a local clock.
      const closingDate = closesAtMidnight && rowDate === date && start === startsAt ? endDate : null;
      const end = readStartEnd([row.timeTo, row.endTime, row.endsAt], rowDate, closingDate);
      if (start === null || end === null || end <= start) return null;
      if (row.durationMinutes !== undefined && row.durationMinutes !== (end - start) / MINUTE) return null;
      if (start !== startsAt || end !== endsAt) return "OTHER";
      if ((rowDate != null && rowDate !== date) || (row.studioId != null && row.studioId !== selection.stationId)
        || !exactServices(row, selection.subServiceIds)) return null;
      const available = [row.available, row.isAvailable, typeof row.booked === "boolean" ? !row.booked : undefined]
        .filter(value => value !== undefined);
      if (available.some(value => typeof value !== "boolean") || new Set(available).size > 1) return null;
      return available.length ? available[0] ? "AVAILABLE" : "UNAVAILABLE" : null;
    });
    const matching = observations.filter(value => value !== "OTHER");
    if (rows.some(row => room(row) === null) || matching.includes(null) || matching.length > 1) return { state: "UNKNOWN" };
    if (matching[0] !== "AVAILABLE") return { state: matching[0] === "UNAVAILABLE" || guaranteedComplete ? "UNAVAILABLE" : "UNKNOWN" };
    if (!guaranteedComplete) return { state: "UNKNOWN" };
  }
  const price = await sources.price(selection, { fromDate: date, fromTime, toTime });
  const rubles = selection.subServiceIds.length === 1
    ? readResidencyCourtPriceRubles(price, selection.subServiceIds[0], sources.priceCurrency) : null;
  if (rubles === null || Number(rubles.toFixed(2)) !== rubles) return { state: "UNKNOWN" };
  const basePriceMinor = Math.round(Math.round(rubles * 100) / selection.shareCount);
  if (now() > cutoffAt) return { state: "UNAVAILABLE" };
  if (!Number.isSafeInteger(basePriceMinor) || basePriceMinor <= 0 || basePriceMinor > 1_000_000) return { state: "UNKNOWN" };
  return { ...selection, state: "AVAILABLE", providerClientId: holder.clientId,
    basePriceMinor, cutoffAt: new Date(cutoffAt).toISOString() };
}
