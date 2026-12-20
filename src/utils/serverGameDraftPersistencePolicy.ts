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

const object = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));

function organizerPayment(metadata: Record<string, unknown> | null | undefined) {
  const split = metadata?.splitPayment;
  if (!object(split) || !Array.isArray(split.payments)) return null;
  const rows = split.payments.filter((row) => object(row) && row.role === "ORGANIZER");
  return rows.length === 1 && object(rows[0]) ? rows[0] : null;
}

function matchesScheduleDraft(record: PadelGameRecord, payload: PadelGameRecordPayload): boolean {
  if (payload.metadata?.schedulePaymentVersion !== 1) return true;
  const expected = payload.metadata.ratingRangePrecise;
  const actual = record.metadata?.ratingRangePrecise;
  if (expected == null ? actual != null : !object(expected) || !object(actual)
    || ["minGrade", "minLevel", "maxGrade", "maxLevel"].some((key) => actual[key] !== expected[key])) return false;
  if (record.metadata?.schedulePaymentVersion !== 1 || record.status !== "PAYMENT_PENDING"
    || !record.tenantKey || !record.updatedAt || !Number.isSafeInteger(record.revision) || Number(record.revision) < 1
    || !payload.organizer.id || record.organizer?.id !== payload.organizer.id
    || record.settings?.payMode !== payload.settings?.payMode
    || record.settings?.minRating !== payload.settings?.minRating
    || record.settings?.maxRating !== payload.settings?.maxRating
    || record.payment?.amount !== payload.payment.amount || record.payment?.paid !== false
    || !payload.booking.exerciseId || record.booking?.exerciseId !== payload.booking.exerciseId
    || !payload.booking.bookingIds?.length || recordBookingIds(record).length !== payload.booking.bookingIds.length
    || record.metadata.paymentRef !== payload.paymentRef) return false;
  if (payload.settings?.payMode === "self") {
    return Boolean(payload.payment.transactionId && record.metadata.scheduleTransactionBound === true);
  }
  const before = organizerPayment(payload.metadata);
  const after = organizerPayment(record.metadata);
  return Boolean(before && after && before.transactionId && typeof before.bookingId === "string" && before.bookingId
    && before.clientId === payload.organizer.id && before.paymentRef === payload.paymentRef
    && before.amount === payload.payment.amount && payload.booking.bookingIds.includes(before.bookingId)
    && before.status === "PAYMENT_PENDING"
    && ["transactionId", "paymentRef", "bookingId", "clientId", "amount", "amountMinor", "status"]
      .every((key) => before[key] === after[key]));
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
  // A stored schedule draft never contains a checkout URL. A read alone cannot
  // vouch for a new link after the current invoice check failed or timed out.
  const requireAck = payload.metadata?.schedulePaymentVersion === 1
    && (payload.settings?.payMode === "split" || paymentRef.startsWith("court1-"));
  if (requireAck && (writeResult.error || writeResult.status !== 200 || !writeResult.data?.id
    || !/^https:\/\/pay\.vivacrm\.ru\/[a-zA-Z0-9_-]{1,512}$/.test(payload.payment.paymentUrl ?? ""))) {
    return { record: null, error: writeError || "Сервер не подтвердил ссылку на оплату" };
  }

  let lastLookupError: string | null = null;
  for (const delayMs of readbackDelaysMs) {
    if (delayMs > 0) await wait(delayMs);
    const lookupResult = await dependencies.lookupDraft(paymentRef, bookingIds);
    if (isExactServerGameDraftReadback(lookupResult.data, paymentRef, bookingIds)
      && (!requireAck || writeResult.data?.id === lookupResult.data.id)
      && matchesScheduleDraft(lookupResult.data, payload)) {
      return { record: lookupResult.data, error: null };
    }
    lastLookupError = lookupResult.error?.message || lastLookupError;
  }

  return {
    record: null,
    error: lastLookupError || writeError || "Сервер не подтвердил сохранение черновика игры",
  };
}
