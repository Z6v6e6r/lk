// Also embedded in the Node-RED candidate. Keep these functions pure and self-contained.
export function zavidovoPeriod(studioId?: string | null, serviceDay?: string | null) {
  if (studioId?.trim().toLowerCase() !== "35a83a42-cf68-4c1c-ba1a-7fb5f1c744e9") return "ordinary";
  if (!serviceDay || !/^\d{4}-\d{2}-\d{2}$/.test(serviceDay)
    || !Number.isFinite(Date.parse(serviceDay)) || new Date(serviceDay).toISOString().slice(0, 10) !== serviceDay
    || serviceDay < "2026-12-20") return "closed";
  return serviceDay < "2026-12-26" ? "opening" : "ordinary";
}

export function zavidovoCourt(roomId?: string | null) {
  const room = roomId?.trim().toLowerCase();
  if (room === "7240febc-d242-4735-b90c-8c8770d842fc") return "2618226d-2478-4b4a-9018-631416c7c66e";
  if (room && [
    "82bae79d-8df6-4690-a8af-41264f0b7117",
    "fd26d911-f11b-42dc-8704-3afe603bc48f",
    "2da33138-e1a0-4dee-b3ae-1fc174a69ff4",
    "3b701f77-7c04-405f-b583-bbf9aae76609",
    "1779c4a4-fd48-477f-bd2d-25706611172e",
  ].includes(room)) return "24e07dde-f232-4a5a-a030-24813b1b81f7";
  return null;
}

export function zavidovoOpeningAmount(from: string, to: string) {
  const minutes = (clock: string) => {
    const m = /^([01]\d|2[0-3]):(00|30)(?::00)?$/.exec(clock);
    return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
  };
  const start = minutes(from);
  const end = minutes(to);
  const duration = (end === 0 ? 1440 : end) - start;
  return start >= 420 && duration > 0 ? duration / 30 * 500 : null;
}

export const ZAVIDOVO_NOTICE = "Завидово · 20–25 декабря — 1 000 ₽ за час корта. Без дополнительных скидок и списаний по абонементам.";
export const ZAVIDOVO_CLOSED = "Бронирование в Завидово доступно на даты с 20 декабря.";
export const ZAVIDOVO_UNCONFIRMED = "Стоимость открытия пока не подтверждена. Выберите другую дату или попробуйте позже.";

// Viva can return an empty collection, a product-keyed map or nested discounts.
export function zavidovoNoDiscount(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.every(zavidovoNoDiscount);
  const items = Object.entries(value);
  let understood = items.length === 0;
  for (const [key, item] of items) {
    if (["discount", "discountPrice", "discountAmount", "discountPercent"].includes(key)) {
      if (item !== 0 && item !== "0" && item !== null) return false;
      understood = true;
    } else if (item && typeof item === "object") {
      if (!zavidovoNoDiscount(item)) return false;
      understood = true;
    }
  }
  return understood;
}

// A redirect without an amount is pending, never proof that the booking was paid.
export function zavidovoCheckoutMatches(reply: unknown, expected: number | null): boolean {
  if (!reply || typeof reply !== "object" || !expected) return false;
  const data = reply as Record<string, unknown>;
  const ref = (id: unknown) => typeof id === "string" && !!id.trim();
  if (typeof data.paymentUrl !== "string") return false;
  try {
    const url = new URL(data.paymentUrl);
    if (url.origin !== "https://pay.vivacrm.ru" || url.username || url.password) return false;
  } catch {
    return false;
  }
  const amounts = ["toPay", "amount", "price", "total", "finalPrice"].filter(key => key in data);
  if (amounts.length) return amounts.every(key => data[key] === expected);
  return ref(data.transactionId) && ref(data.exerciseId)
    && Array.isArray(data.bookingIds) && data.bookingIds.length === 1 && ref(data.bookingIds[0]);
}
