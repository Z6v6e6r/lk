import type { ApiResult, BookingsResponse, Booking, PaymentUrl } from "./apiClient";

type Checkout = {
  studioId: string;
  roomId: string;
  clientId: string;
  from: string;
  to: string;
  rubles: number;
  // Only the station-specific server draft verifies the invoice when Viva
  // omits the reservation cost. A candidate URL is never proof of settlement.
  verifiedDraftRequired?: boolean;
  current: () => boolean;
  bookings: () => Promise<ApiResult<BookingsResponse>>;
  available: () => Promise<boolean>;
  submit: () => Promise<ApiResult<unknown>>;
};

type Row = Record<string, unknown>;
const record = (x: unknown): x is Row => !!x && typeof x === "object" && !Array.isArray(x);
const ref = (x: unknown): x is string => typeof x === "string" && /^[\w-]{1,128}$/.test(x);
const checkoutUrl = (s: unknown): s is string =>
  typeof s === "string" && /^https:\/\/pay\.vivacrm\.ru\/[A-Za-z0-9_-]{1,512}$/.test(s);
const pending = "Проверяем уже отправленную заявку. Нажмите ещё раз, чтобы проверить счёт. Новую бронь создавать не нужно.";
const conflict = "На это время уже есть бронь. Проверьте её в личном кабинете или обратитесь в поддержку.";
const refused = (message: string): ApiResult<PaymentUrl> =>
  ({ data: null, error: { message, status: 409 }, status: 409 });

function instant(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return NaN;
  return Date.parse(/Z$|[+-]\d{2}:?\d{2}$/.test(value) ? value : value + "+03:00");
}

function payment(c: Checkout, url: string, transactionId: string, booking: string, exercise: string): ApiResult<PaymentUrl> {
  return { status: 200, error: null, data: { paymentUrl: url, transactionId, bookingIds: [booking],
    exerciseId: exercise, vivaExerciseId: exercise, toPay: c.rubles, paid: null } };
}

// The end-user bookings read is scoped to the authenticated account. An occupied
// window on another court blocks another reservation but never supplies a link.
function inTime(value: unknown) {
  if (!record(value)) return true;
  return [value.paymentDueDate, value.expiresAt, value.paymentExpiresAt].every(x =>
    x == null || (typeof x === "string" && /(?:Z|[+-]\d\d:\d\d)$/.test(x) && Date.parse(x) > Date.now()));
}

async function inspect(c: Checkout) {
  const { data, error } = await c.bookings();
  if (!c.current() || error || !data || !Array.isArray(data.content)
    || data.last !== true || data.number !== 0 || data.totalElements !== data.content.length) throw Error();
  const overlapping: Booking[] = [];
  for (const b of data.content) {
    if (b.isCancelled === true || b.cancelled === true) continue;
    const e = b.exercise;
    if (!e?.studio?.id) throw Error();
    if (e.studio.id !== c.studioId) continue;
    const start = instant(e.timeFrom), end = instant(e.timeTo);
    if (!(start < end)) throw Error();
    if (start < instant(c.to) && end > instant(c.from)) overlapping.push(b);
  }
  if (!overlapping.length) return null;
  const b = overlapping[0], e = b.exercise, t = b.transactionStatus, card = t?.cardPaymentStatus;
  if (overlapping.length !== 1 || !e || e.room?.id !== c.roomId
    || instant(e.timeFrom) !== instant(c.from) || instant(e.timeTo) !== instant(c.to)
    || e.isCancelled || e.cancelled || e.canceled || e.archived || b.cancelledAt || b.cancellationDate
    || b.isCancelled !== false || b.clientSubscriptionId || b.visitConfirmed
    || !ref(b.id) || !ref(e.id) || !ref(t?.transactionId) || t.transactionStatus !== "WAITING"
    || card?.status !== "NEW" || !checkoutUrl(card.paymentUrl)
    || !inTime(t) || !inTime(card) || !inTime(b)
    || (b.cost !== c.rubles * 100 && !(b.cost == null && c.verifiedDraftRequired))) return refused(conflict);
  return payment(c, card.paymentUrl, t.transactionId, b.id, e.id);
}

function parseReply(raw: unknown, rubles: number) {
  const outer = record(raw) ? raw : {};
  const parts = [outer];
  for (const part of parts) {
    if (parts.length > 20) throw Error();
    for (const nested of [part.data, part.result, part.transaction, part.cardPaymentInfo,
      part.cardPaymentStatus, part.transactionStatus, part.payment, part.operationResult]) {
      if (record(nested)) parts.push(nested);
    }
  }
  const one = (values: unknown[]) => {
    const present = [...new Set(values.filter(x => x != null))];
    if (present.length > 1) throw Error();
    return present[0];
  };
  const urls: unknown[] = typeof raw === "string" ? [raw] : [];
  const bookings: unknown[] = [];
  let hasAmount = false;
  for (const p of parts) {
    for (const key of ["toPay", "amount", "price", "total", "finalPrice", "sum"]) {
      const n = p[key];
      if (n != null) hasAmount = true;
      if (n != null && n !== rubles && n !== rubles * 100) throw Error();
    }
    if (p.currency != null && p.currency !== "RUB") throw Error();
    if (p.paid || p.isCancelled || p.cancelled || p.refunded
      || [p.status, p.transactionStatus].some(s => typeof s === "string" && !["NEW", "WAITING", "PENDING"].includes(s))) throw Error();
    for (const key of ["amountMinor", "toPayMinor", "totalAmountMinor"]) {
      if (p[key] === undefined) continue;
      if (p[key] !== rubles * 100) throw Error();
      hasAmount = true;
    }
    if (!inTime(p)) throw Error();
    urls.push(p.paymentUrl, p.paymentLink, p.redirectUrl, p.checkoutUrl, p.cardPaymentUrl, p.paymentPageUrl);
    bookings.push(p.bookingId);
    if (p.bookingIds != null) {
      if (!Array.isArray(p.bookingIds) || p.bookingIds.length !== 1) throw Error();
      bookings.push(p.bookingIds[0]);
    }
  }
  const url = one(urls);
  const transaction = one(parts.flatMap(x => [x.transactionId, x.transactionUuid]));
  const booking = one(bookings), exercise = one(parts.map(x => x.exerciseId));
  if ((url != null && !checkoutUrl(url)) || [transaction, booking, exercise].some(x => x != null && !ref(x))) throw Error();
  const identified = hasAmount || (outer.paymentUrl === url && outer.transactionId === transaction
    && outer.exerciseId === exercise && Array.isArray(outer.bookingIds) && outer.bookingIds[0] === booking);
  return { url, transaction, booking, exercise, identified };
}

async function digest(text: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

// Serialize tabs and persist only opaque half-hour keys plus a timestamp. A lost
// response must survive a reload. Never keep the link, token or client ID here.
export async function zavidovoCheckout(c: Checkout): Promise<ApiResult<PaymentUrl>> {
  let sent = false;
  try {
    const start = instant(c.from), end = instant(c.to);
    if (!c.clientId || !c.current() || !(end > start) || end - start > 86400000
      || (end - start) / 1800000 * 500 !== c.rubles) return refused(conflict);
    const lock = "lk:zav:v1:" + await digest(JSON.stringify([c.clientId, c.studioId]));
    const keys: string[] = [];
    for (let t = start; t < end; t += 1800000) keys.push(lock + ":" + await digest(String(t)));
    return await navigator.locks.request(lock, { ifAvailable: true }, async held => {
      if (!held || !c.current()) return refused(pending);
      const existing = await inspect(c);
      if (existing) {
        if (existing.data) existing.data.resumedOpening = true;
        return existing;
      }
      const recent = keys.some(k => {
        const stamp = localStorage.getItem(k);
        return stamp !== null && !(Date.now() - Number(stamp) > 35 * 60000);
      });
      if (recent) return refused(pending);
      if (!await c.available() || !c.current()) return refused("Корт недоступен. Обновите расписание.");
      const stamp = String(Date.now());
      for (const k of keys) {
        localStorage.setItem(k, stamp);
        if (localStorage.getItem(k) !== stamp) throw Error();
      }
      sent = true;
      const reply = await c.submit().catch(() => null);
      if (!c.current()) return refused(pending);
      const r = parseReply(reply?.error ? null : reply?.data, c.rubles);
      if (reply && [200, 201].includes(Number(reply.status)) && r.identified && checkoutUrl(r.url) && ref(r.transaction) && ref(r.booking) && ref(r.exercise)) {
        return payment(c, r.url, r.transaction, r.booking, r.exercise);
      }
      // A partial /pay echo is never grounds for resubmission. Recover the
      // original transaction from one exact, still payable reservation.
      const waits = c.verifiedDraftRequired
        ? [0, 350, 900, 1600, 2500, 4000, 6000, 8000, 8000, 9000]
        : [0, 350, 900];
      for (const delay of waits) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        if (!c.current()) return refused(pending);
        const found = await inspect(c);
        if (!found) continue;
        const p = found.data;
        if (!p || (r.url && r.url !== p.paymentUrl) || (r.booking && r.booking !== p.bookingIds?.[0])
          || (r.transaction && r.transaction !== p.transactionId) || (r.exercise && r.exercise !== p.exerciseId)) return refused(conflict);
        return found;
      }
      return refused(pending);
    });
  } catch {
    return refused(sent ? pending : "Не удалось проверить действующие брони. Обновите страницу и повторите проверку.");
  }
}
