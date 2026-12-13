import { readResidencyCourtPriceRubles } from "./residency-court-price.mjs";

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const isUuid = value => typeof value === "string" && UUID.test(value);
const record = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const isClosed = row => [row.isCancelled, row.isCanceled, row.cancelled, row.canceled, row.archived].some(value => value === true)
  || ["CANCELLED", "CANCELED", "ARCHIVED", "DELETED", "FINISHED", "COMPLETED"].includes(row.status);
const startPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+03:00$/;
const toMoscow = time => new Date(time + 180 * 60_000).toISOString().slice(0, 19) + "+03:00";

export function residencyJoinSelection(value, input = false) {
  if (!record(value) || value.targetKind !== "EXISTING_GAME" || typeof value.gameId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value.gameId)
    || (input && Object.keys(value).sort().join(",") !== "durationMinutes,gameId,startsAt,targetKind")
    || ![60, 90, 120].includes(value.durationMinutes)
    || typeof value.startsAt !== "string" || !startPattern.test(value.startsAt)) return null;
  const start = Date.parse(value.startsAt);
  return Number.isFinite(start) && toMoscow(start) === value.startsAt
    ? { targetKind: value.targetKind, gameId: value.gameId, startsAt: value.startsAt, durationMinutes: value.durationMinutes } : null;
}

function agreedId(values) {
  const aliases = values.filter(value => value != null && value !== "");
  return aliases.length && aliases.every(value => isUuid(value) && value === aliases[0]) ? aliases[0] : null;
}

function agreedServices(values) {
  const aliases = values.filter(value => value != null);
  if (!aliases.length || !aliases.every(value => Array.isArray(value) && value.length > 0 && value.length <= 20
    && value.every(isUuid) && new Set(value).size === value.length)) return null;
  const first = [...aliases[0]].sort();
  return aliases.every(value => JSON.stringify([...value].sort()) === JSON.stringify(first)) ? first : null;
}

export function validResidencyJoinSnapshot(target) {
  return Boolean(residencyJoinSelection(target) && [target.providerClientId, target.exerciseId,
    target.stationId, target.roomId, target.masterServiceId].every(isUuid) && agreedServices([target.subServiceIds])
    && [2, 4].includes(target.shareCount) && Number.isSafeInteger(target.basePriceMinor)
    && target.basePriceMinor > 0 && target.basePriceMinor <= 1_000_000 && target.currency === "RUB");
}

export function readResidencyJoinSharePrice(raw, serviceId, shares, scopedCurrency) {
  const rubles = readResidencyCourtPriceRubles(raw, serviceId, scopedCurrency);
  if (rubles === null || ![2, 4].includes(shares)) return null;
  const share = Math.round(Math.round(rubles * 100) / shares);
  return Number.isSafeInteger(share) && share > 0 && share <= 1_000_000 ? share : null;
}

export async function resolveResidencyJoinTarget(raw, sources, now) {
  const target = residencyJoinSelection(raw);
  if (!target || Date.parse(target.startsAt) <= now()) return null;

  const holder = await sources.profile();
  const games = await sources.readGames(target.gameId);
  if (!Array.isArray(games) || games.length !== 1 || !record(games[0]) || games[0].id !== target.gameId) return null;
  const game = games[0];
  const booking = game.booking;
  const metadata = game.metadata;
  const split = metadata?.splitPayment;
  if (!record(booking) || !record(split) || split.enabled !== true || isClosed(game) || isClosed(split)) return null;
  const exerciseId = agreedId([split.vivaExerciseId, split.viva_exercise_id, booking.vivaExerciseId, booking.exerciseId,
    metadata.vivaExerciseId, metadata.exerciseId, metadata.viva_exercise_id, metadata.exercise_id, split.exerciseId, split.exercise_id]);
  const stationId = agreedId([booking.studioId, metadata.studioId]);
  const roomId = agreedId([booking.roomId, metadata.roomId]);
  const masterServiceId = agreedId([booking.masterServiceId, metadata.masterServiceId]);
  const subServiceIds = agreedServices([booking.subServiceIds, metadata.subServiceIds]);
  if (![booking.timeFrom, booking.timeTo].every(value => typeof value === "string" && /^\d{2}:\d{2}(?::00)?$/.test(value))) return null;
  const slotStart = String(booking.date) + "T" + String(booking.timeFrom).slice(0, 5) + ":00+03:00";
  const start = Date.parse(target.startsAt);
  const end = start + target.durationMinutes * 60_000;
  const localEnd = toMoscow(end);
  const endClock = localEnd.slice(11, 16);
  const shareCount = split.shareCount ?? game.maxPlayers;
  if (!exerciseId || !stationId || !roomId || !masterServiceId || !subServiceIds || ![2, 4].includes(shareCount)
    || (game.maxPlayers != null && game.maxPlayers !== shareCount)
    || slotStart !== target.startsAt || booking.timeTo.slice(0, 5) !== endClock
    || (localEnd.slice(0, 10) !== booking.date && endClock !== "00:00")
    || (booking.durationMinutes != null && booking.durationMinutes !== target.durationMinutes)) return null;

  const exercise = await sources.exercise(exerciseId);
  if (!record(exercise) || isClosed(exercise) || agreedId([exercise.id, exercise.exerciseId]) !== exerciseId
    || agreedId([exercise.studioId, exercise.studio?.id]) !== stationId
    || agreedId([exercise.roomId, exercise.room?.id, exercise.courtId]) !== roomId
    || ![exercise.timeFrom, exercise.startsAt].some(value => value != null)
    || [exercise.timeFrom, exercise.startsAt].some(value => value != null && Date.parse(value) !== start)
    || ![exercise.timeTo, exercise.endsAt].some(value => value != null)
    || [exercise.timeTo, exercise.endsAt].some(value => value != null && Date.parse(value) !== end)) return null;
  const counts = [exercise.clientsCount, exercise.bookingsCount].filter(value => value !== undefined);
  const capacities = [exercise.maxClientsCount, exercise.capacity].filter(value => value !== undefined);
  if (counts.some(value => !Number.isSafeInteger(value) || value < 0)
    || capacities.some(value => !Number.isSafeInteger(value) || value <= 0)
    || new Set(counts).size > 1 || new Set(capacities).size > 1
    || (counts.length && capacities.length && counts[0] >= capacities[0])) return null;
  const exerciseType = exercise.type?.id ?? exercise.exerciseType?.id ?? exercise.typeId;
  const direction = exercise.direction?.id ?? exercise.exerciseDirection?.id ?? exercise.directionId;
  const knownOpenGame = exerciseType === 2349 ? [6181, 6182, 6975].includes(direction)
    : exerciseType === 1613 || [4588, 6180].includes(direction);
  if (!knownOpenGame || start <= now() || !isUuid(holder?.clientId) || subServiceIds.length !== 1) return null;
  const rawPrice = await sources.price({ stationId, roomId, masterServiceId, subServiceId: subServiceIds[0], date: booking.date,
    fromTime: booking.timeFrom.slice(0, 5), toTime: booking.timeTo.slice(0, 5) });
  const basePriceMinor = split.shareAmountMinor;
  const quotedShareMinor = readResidencyJoinSharePrice(rawPrice, subServiceIds[0], shareCount, sources.priceCurrency);
  // The trusted original game fixes the JOIN base. A live court tariff is only
  // a cross-check and cannot fill in missing or contradictory original terms.
  if (!Number.isSafeInteger(basePriceMinor) || basePriceMinor < 1 || basePriceMinor > 1_000_000
    || quotedShareMinor !== basePriceMinor) throw new Error("RESIDENCY_JOIN_PRICE_UNVERIFIED");
  return start > now() ? { ...target, providerClientId: holder.clientId, exerciseId, stationId, roomId, masterServiceId,
    subServiceIds, shareCount, basePriceMinor, currency: "RUB" } : null;
}
