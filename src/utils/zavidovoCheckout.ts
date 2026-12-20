import type { ApiResult, PaymentUrl } from "./apiClient";

type Checkout = {
  ordinary?: boolean;
  studioId: string;
  roomId: string;
  clientId: string;
  from: string;
  to: string;
  rubles: number;
  paymentRef: string;
  current: () => boolean;
  lookup: (preflight: boolean) => Promise<ApiResult<unknown>>;
  available: () => Promise<boolean>;
  submit: () => Promise<ApiResult<unknown>>;
};

type Row = Record<string, unknown>;
const record = (x: unknown): x is Row => !!x && typeof x === "object" && !Array.isArray(x);
const ref = (x: unknown): x is string => typeof x === "string" && /^[\w-]{1,128}$/.test(x);
const callback = (c: Checkout, x: unknown): x is string => typeof x === "string"
  && (c.ordinary ? /^court1-[\w-]{12,64}$/ : /^zav1-[\w-]{12,64}$/).test(x);
const pending = "Счёт пока не найден. Нажмите ещё раз, чтобы проверить уже отправленную заявку.";
const conflict = "На это время уже есть бронь. Проверьте её в личном кабинете или обратитесь в поддержку.";
const refused = (message: string): ApiResult<PaymentUrl> =>
  ({ data: null, error: { message, status: 409 }, status: 409 });

async function digest(text: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

function verified(c: Checkout, row: Row, intent: unknown, resume: boolean): ApiResult<PaymentUrl> {
  const legacy = resume && intent === null;
  if (!legacy && (!record(intent) || !callback(c, intent.paymentRef)
    || typeof intent.checkedAt !== "number" || !Number.isSafeInteger(intent.checkedAt)
    || typeof row.createdAt !== "number" || row.createdAt < intent.checkedAt - 3000
    || row.createdAt > intent.checkedAt + 120000)) return refused(conflict);
  if (row.state !== "READY"
    || typeof row.createdAt !== "number" || !Number.isSafeInteger(row.createdAt)
    || row.amountMinor !== Math.round(c.rubles * 100) || !ref(row.bookingId) || !ref(row.exerciseId)
    || !ref(row.transactionId) || typeof row.paymentUrl !== "string"
    || !/^https:\/\/pay\.vivacrm\.ru\/[A-Za-z0-9_-]{1,512}$/.test(row.paymentUrl)
    || typeof row.paymentDueDate !== "string" || !(Date.parse(row.paymentDueDate) > Date.now())) return refused(conflict);
  return { status: 200, error: null, data: { paymentUrl: row.paymentUrl, transactionId: row.transactionId,
    bookingIds: [row.bookingId], exerciseId: row.exerciseId, vivaExerciseId: row.exerciseId,
    toPay: c.rubles, paid: null, openingRef: record(intent) && callback(c, intent.paymentRef) ? intent.paymentRef : undefined, resumedOpening: resume } };
}

async function resolve(c: Checkout, preflight = false) {
  const reply = await c.lookup(preflight);
  if (reply.status === 409) return { state: "BLOCKED" };
  if (reply.error || reply.status !== 200 || !record(reply.data)) throw Error();
  return reply.data;
}

// A slot marker survives uncertain transport, a reload and the next click.
// Only store the opaque callback and server clock, never a credential or URL.
export async function zavidovoCheckout(c: Checkout): Promise<ApiResult<PaymentUrl>> {
  let sent = false;
  try {
    const start = Date.parse(c.from), end = Date.parse(c.to);
    if (!c.clientId || !callback(c, c.paymentRef) || !c.current() || !(end > start) || end - start > 86400000
      || (c.ordinary
        ? !(c.rubles > 0) || !Number.isSafeInteger(Math.round(c.rubles * 100))
          || Math.abs(c.rubles * 100 - Math.round(c.rubles * 100)) > 0.000001 || (end - start) % 1800000 !== 0
        : (end - start) / 1800000 * 500 !== c.rubles)) return refused(conflict);
    const lock = (c.ordinary ? "lk:court:v1:" : "lk:zav:v1:") + await digest(JSON.stringify([c.clientId, c.studioId]));
    const attempt = lock + ":intent:" + await digest(JSON.stringify([c.roomId, start, end]));
    const keys: string[] = [];
    for (let t = start; t < end; t += 1800000) keys.push(lock + ":" + await digest(String(t)));
    return await navigator.locks.request(lock, { ifAvailable: true }, async held => {
      if (!held || !c.current()) return refused(pending);
      const before = await resolve(c, true);
      if (!c.current()) return refused(pending);
      if (before.state === "READY") {
        return verified(c, before, JSON.parse(localStorage.getItem(attempt) || "null"), true);
      }
      if (before.state === "PENDING") return refused(pending);
      if (before.state !== "CLEAR" || typeof before.checkedAt !== "number" || !Number.isSafeInteger(before.checkedAt)) {
        return refused(conflict);
      }
      if (keys.some(k => {
        const stamp = localStorage.getItem(k);
        return stamp !== null && !(Date.now() - Number(stamp) > 35 * 60000);
      })) return refused(pending);
      if (!await c.available() || !c.current()) return refused("Корт недоступен. Обновите расписание.");
      const stamp = String(Date.now());
      const intent = { paymentRef: c.paymentRef, checkedAt: before.checkedAt };
      localStorage.setItem(attempt, JSON.stringify(intent));
      if (localStorage.getItem(attempt) !== JSON.stringify(intent)) throw Error();
      for (const k of keys) {
        localStorage.setItem(k, stamp);
        if (localStorage.getItem(k) !== stamp) throw Error();
      }
      sent = true;
      // The master-service response may be partial, delayed or lost. The
      // authenticated server lookup alone supplies the link and payment identity.
      const submitted = async () => { await c.submit().catch(() => null); };
      await Promise.race([submitted(), new Promise(resolve => setTimeout(resolve, 1500))]);
      const deadline = Date.now() + 20000;
      for (const wait of [0, 500, 1400, 3000, 5000]) {
        if (wait) await new Promise(resolve => setTimeout(resolve, wait));
        if (!c.current()) return refused(pending);
        if (Date.now() >= deadline) break;
        const result = await resolve(c).catch(() => null);
        if (!c.current()) return refused(pending);
        if (result?.state === "BLOCKED") return refused(conflict);
        if (result?.state === "READY") return verified(c, result, intent, false);
      }
      return refused(pending);
    });
  } catch {
    return refused(sent ? pending : "Не удалось проверить действующие брони. Обновите страницу и повторите проверку.");
  }
}
