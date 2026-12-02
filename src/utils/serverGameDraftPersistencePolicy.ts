import type {
  PadelGameRecord,
  PadelGameRecordPayload,
} from "./apiClient";

export interface ServerGameDraftApiResult {
  data: PadelGameRecord | null;
  error: { message: string } | null;
  status: number | null;
}

export interface ServerGameDraftPersistenceDependencies {
  createDraft: (
    payload: PadelGameRecordPayload,
    options: { retries: number; keepalive: boolean },
  ) => Promise<ServerGameDraftApiResult>;
  lookupDraft: (
    paymentRef: string,
    bookingIds: string[],
  ) => Promise<ServerGameDraftApiResult>;
  wait?: (delayMs: number) => Promise<void>;
  readbackDelaysMs?: number[];
}

export interface ServerGameDraftPersistenceResult {
  record: PadelGameRecord | null;
  error: string | null;
}

const DEFAULT_READBACK_DELAYS_MS = [0, 250, 750, 1_500, 3_000, 5_000];

function uniqueStrings(values: Array<string | null | undefined>): string[] {
  return Array.from(new Set(values.map((value) => String(value || "").trim()).filter(Boolean)));
}

function recordPaymentRefs(record: PadelGameRecord): string[] {
  const metadata = record.metadata && typeof record.metadata === "object"
    ? record.metadata
    : {};
  const splitPayment = metadata.splitPayment && typeof metadata.splitPayment === "object"
    ? metadata.splitPayment as Record<string, unknown>
    : {};
  const payments = Array.isArray(splitPayment.payments)
    ? splitPayment.payments.filter((item): item is Record<string, unknown> => (
      Boolean(item) && typeof item === "object" && !Array.isArray(item)
    ))
    : [];

  return uniqueStrings([
    typeof metadata.paymentRef === "string" ? metadata.paymentRef : null,
    typeof splitPayment.paymentRef === "string" ? splitPayment.paymentRef : null,
    ...payments.map((item) => typeof item.paymentRef === "string" ? item.paymentRef : null),
  ]);
}

function recordBookingIds(record: PadelGameRecord): string[] {
  const metadata = record.metadata && typeof record.metadata === "object"
    ? record.metadata
    : {};
  const metadataBookingIds = Array.isArray(metadata.bookingIds)
    ? metadata.bookingIds
    : [];
  return uniqueStrings([
    record.booking?.bookingId,
    ...(record.booking?.bookingIds ?? []),
    ...metadataBookingIds.map((value) => typeof value === "string" ? value : null),
  ]);
}

export function isExactServerGameDraftReadback(
  record: PadelGameRecord | null | undefined,
  paymentRefRaw: string,
  expectedBookingIdsRaw: string[],
): record is PadelGameRecord {
  if (!record?.id) return false;
  const paymentRef = paymentRefRaw.trim();
  if (!paymentRef || !recordPaymentRefs(record).includes(paymentRef)) return false;

  const expectedBookingIds = uniqueStrings(expectedBookingIdsRaw);
  if (expectedBookingIds.length === 0) return true;
  const actualBookingIds = new Set(recordBookingIds(record));
  return expectedBookingIds.every((bookingId) => actualBookingIds.has(bookingId));
}

export async function persistServerGameDraftWithReadback(
  paymentRefRaw: string,
  payload: PadelGameRecordPayload,
  bookingIdsRaw: string[],
  dependencies: ServerGameDraftPersistenceDependencies,
): Promise<ServerGameDraftPersistenceResult> {
  const paymentRef = paymentRefRaw.trim();
  const bookingIds = uniqueStrings(bookingIdsRaw);
  if (!paymentRef) {
    return { record: null, error: "Не удалось определить ссылку платежа для сохранения игры" };
  }

  const wait = dependencies.wait ?? ((delayMs: number) => new Promise((resolve) => {
    globalThis.setTimeout(resolve, delayMs);
  }));
  const readbackDelaysMs = dependencies.readbackDelaysMs ?? DEFAULT_READBACK_DELAYS_MS;

  // The split/create request has already created Viva state. Never repeat a
  // draft write after an ambiguous transport result; recover only by readback.
  const writeResult = await dependencies.createDraft(payload, { retries: 0, keepalive: true });
  const writeError = writeResult.error?.message ?? null;

  let lastLookupError: string | null = null;
  for (const delayMs of readbackDelaysMs) {
    if (delayMs > 0) await wait(delayMs);
    const lookupResult = await dependencies.lookupDraft(paymentRef, bookingIds);
    if (isExactServerGameDraftReadback(lookupResult.data, paymentRef, bookingIds)) {
      return { record: lookupResult.data, error: null };
    }
    lastLookupError = lookupResult.error?.message || lastLookupError;
  }

  return {
    record: null,
    error: lastLookupError || writeError || "Сервер не подтвердил сохранение черновика игры",
  };
}

export async function persistRecoveredSubscriptionGameWithReadback(
  payload: PadelGameRecordPayload,
  existingCardOnly: boolean,
  isCurrent: () => boolean,
  dependencies: Pick<ServerGameDraftPersistenceDependencies, "wait" | "readbackDelaysMs"> & {
    lookup: (paymentRef: string, bookingIds: string[]) => Promise<ServerGameDraftApiResult & { missing: boolean }>;
    createGame: ServerGameDraftPersistenceDependencies["createDraft"];
  },
): Promise<ServerGameDraftPersistenceResult & { reused?: boolean }> {
  const ref = payload.paymentRef;
  const bookingIds = payload.booking.bookingIds ?? [];
  const exerciseId = payload.booking.exerciseId;
  if (!ref || bookingIds.length !== 1 || !exerciseId || !payload.organizer.id) {
    return { record: null, error: "Не удалось связать игру с подтверждённой бронью" };
  }
  const lookup = () => dependencies.lookup(ref, bookingIds);
  const matches = (game: PadelGameRecord | null): game is PadelGameRecord => {
    const booking = game?.booking;
    const split = game?.metadata?.splitPayment as Record<string, unknown> | undefined;
    const exerciseAliases = [booking?.exerciseId, booking?.vivaExerciseId, split?.vivaExerciseId]
      .filter(id => id != null);
    return !!game?.id && game.archived !== true && (game.status === "PAID" || game.status === "PAYED")
      && game.payment?.paid === true && game.payment.amount === 0 && !game.payment.paymentUrl
      && game.settings?.isPrivate === true && game.settings.payMode === "split" && split?.selectedPaymentMode === "subscription"
      && split.organizerBookingId === bookingIds[0] && game.organizer?.id === payload.organizer.id
      && exerciseAliases.length > 0 && exerciseAliases.every(id => id === exerciseId)
      && recordBookingIds(game).includes(bookingIds[0])
      && booking?.studioId === payload.booking.studioId && booking?.roomId === payload.booking.roomId
      && Date.parse(booking.timeFromIso ?? "") === Date.parse(payload.booking.timeFromIso)
      && Date.parse(booking.timeToIso ?? "") === Date.parse(payload.booking.timeToIso)
      && game.invite?.maxPlayers === payload.invite?.maxPlayers;
  };
  const existing = await lookup();
  const complete = !existing.error && existing.status === 200;
  if (complete && matches(existing.data) && isCurrent()) {
    return { record: existing.data, error: null, reused: true };
  }
  if (existingCardOnly || !complete || !existing.missing || existing.data || !isCurrent()) {
    return { record: null, error: existing.error?.message
      || (existingCardOnly && existing.missing
        ? "Бронь подтверждена. Обратитесь в поддержку для восстановления карточки."
        : "Не удалось подтвердить карточку по исходной брони") };
  }

  // Both attempts use the original server receipt's paymentRef. An ambiguous
  // write is followed by reads only; it never replays split CREATE.
  let writeError: string | null = null;
  try {
    const result = await dependencies.createGame(payload, { retries: 0, keepalive: true });
    writeError = result.error?.message ?? null;
  } catch {
    // The card may have been committed before the response was lost.
  }
  const wait = dependencies.wait ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  for (const delay of dependencies.readbackDelaysMs ?? DEFAULT_READBACK_DELAYS_MS) {
    if (delay > 0) await wait(delay);
    if (!isCurrent()) break;
    const saved = await lookup();
    if (!saved.error && saved.status === 200 && matches(saved.data) && recordPaymentRefs(saved.data).includes(ref)) {
      return { record: saved.data, error: null };
    }
    if (!saved.missing) break;
  }
  return { record: null, error: writeError || "Сохранение карточки пока не подтверждено" };
}
