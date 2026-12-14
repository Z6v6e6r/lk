export type PadelDayAttempt = { guardId: string; idempotencyKey: string; productId: string; amountMinor: number };

export function padelDayPaymentLink(value: unknown, amountMinor: number): string | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || !row.id || row.state !== "AWAITING_PAYMENT"
    || !Number.isSafeInteger(amountMinor) || amountMinor <= 0 || row.amountMinor !== amountMinor) return null;
  const card = row.cardPaymentInfo as Record<string, unknown> | undefined;
  const links = [row.paymentUrl, card?.paymentUrl].filter(link => link != null);
  const link = links[0];
  if (typeof link !== "string" || new Set(links).size !== 1 || !link.startsWith("https://pay.vivacrm.ru/")) return null;
  try {
    const url = new URL(link);
    if (url.origin !== "https://pay.vivacrm.ru" || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}
