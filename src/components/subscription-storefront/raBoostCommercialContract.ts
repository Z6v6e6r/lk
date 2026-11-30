/**
 * Pure contract for the server-owned RA Boost commercial checkout.
 * No browser, storage or network access: the client and tests share this parser.
 */
export const RA_BOOST_PRODUCT_ID = 'aa5f492e-17d1-4f02-be28-16dad1660f84';
export const RA_BOOST_AMOUNT_MINOR = 880000;
export const RA_BOOST_COMMERCIAL_PATH = '/lk/subscriptions/ra-boost';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

export class RaBoostContractError extends Error {
  constructor(message: string) { super(message); this.name = 'RaBoostContractError'; }
}

export type RaBoostPurchase =
  | { status: 'AWAITING_PAYMENT'; orderId: string; paymentUrl: string; amountMinor: number }
  | { status: 'ACTIVATION_PENDING' | 'PAID'; orderId: string; amountMinor: number }
  | { status: 'ACTIVE' | 'ALREADY_ACTIVE'; orderId: string; amountMinor: number; activatedAt?: number; expiresAt: number }
  | { status: 'CLOSED'; orderId?: string; amountMinor: number };

export type RaBoostStatus =
  | { status: 'PENDING' | 'UNKNOWN'; code?: string }
  | { status: 'PAID'; orderId: string }
  | { status: 'ACTIVE'; orderId: string; activatedAt: number; expiresAt: number }
  | { status: 'CLOSED'; orderId: string };

function exactObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readBody(value: unknown): Record<string, unknown> | null {
  const body = exactObject(value);
  if (!body || body.contractVersion !== 1 || body.currency !== 'RUB' || body.amountMinor !== RA_BOOST_AMOUNT_MINOR) return null;
  return body;
}

function readOrderId(value: unknown): string | null {
  return typeof value === 'string' && UUID.test(value) ? value : null;
}

/**
 * The Node-RED route emits activation instants as numeric epoch milliseconds
 * (`Date.parse` results). Strings are still accepted for compatibility, but the
 * server format must never be rejected as an unconfirmed activation.
 */
function readInstant(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? value : null;
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;
}

/** Strict parser: an unknown or partial answer never becomes payment evidence. */
export function parseRaBoostPurchaseResponse(status: number, payload: unknown): RaBoostPurchase {
  if (status === 202) {
    const body = exactObject(payload);
    if (body?.status === 'UNKNOWN' && body.action === 'PURCHASE') {
      throw new RaBoostContractError('Платёж отправлен, но результат пока неизвестен. Не повторяйте оплату: проверьте статус.');
    }
    throw new RaBoostContractError('Не удалось подтвердить результат покупки. Проверьте статус перед новой попыткой.');
  }
  const body = readBody(payload);
  if (!body || body.action !== 'PURCHASE') throw new RaBoostContractError('Не удалось подтвердить результат покупки. Проверьте статус перед новой попыткой.');
  const orderId = readOrderId(body.orderId);
  if (body.status === 'AWAITING_PAYMENT') {
    const url = body.paymentUrl;
    if (!orderId || typeof url !== 'string' || url.length > 4096) throw new RaBoostContractError('Ссылка на оплату не подтверждена. Проверьте статус перед новой попыткой.');
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new RaBoostContractError('Ссылка на оплату не подтверждена. Проверьте статус перед новой попыткой.'); }
    if (parsed.protocol !== 'https:' || parsed.origin !== 'https://pay.vivacrm.ru' || parsed.username || parsed.password || parsed.port) {
      throw new RaBoostContractError('Ссылка на оплату не подтверждена. Проверьте статус перед новой попыткой.');
    }
    return { status: 'AWAITING_PAYMENT', orderId, paymentUrl: parsed.href, amountMinor: RA_BOOST_AMOUNT_MINOR };
  }
  if (body.status === 'ACTIVATION_PENDING' || body.status === 'PAID') {
    if (!orderId) throw new RaBoostContractError('Не удалось подтвердить заказ. Проверьте статус.');
    return { status: body.status, orderId, amountMinor: RA_BOOST_AMOUNT_MINOR };
  }
  if (body.status === 'ACTIVE' || body.status === 'ALREADY_ACTIVE') {
    const expiresAt = readInstant(body.expiresAt);
    const activatedAt = readInstant(body.activatedAt);
    if (!orderId || expiresAt === null || expiresAt <= Date.now() || (body.status === 'ALREADY_ACTIVE' && activatedAt === null)) {
      throw new RaBoostContractError('Права РАбусты не подтверждены. Проверьте статус.');
    }
    return { status: body.status, orderId, amountMinor: RA_BOOST_AMOUNT_MINOR, expiresAt, ...(activatedAt === null ? {} : { activatedAt }) };
  }
  if (body.status === 'CLOSED') {
    return { status: 'CLOSED', ...(orderId ? { orderId } : {}), amountMinor: RA_BOOST_AMOUNT_MINOR };
  }
  throw new RaBoostContractError('Не удалось подтвердить результат покупки. Проверьте статус перед новой попыткой.');
}

/**
 * What a saved paid marker still means. The browser marker is UX state; the server
 * answer decides whether the attempt stays active, is still pending, or was closed by
 * expiry/refund and is therefore free for a later purchase. A missing answer keeps the
 * marker so a network error can never cause a second charge.
 */
export type RaBoostPaidVerdict = 'active' | 'pending' | 'closed' | 'unverified';

export function raBoostPaidVerdict(status: RaBoostStatus | null): RaBoostPaidVerdict {
  if (!status) return 'unverified';
  if (status.status === 'ACTIVE') return 'active';
  if (status.status === 'CLOSED') return 'closed';
  return 'pending';
}

export function parseRaBoostStatusResponse(status: number, payload: unknown): RaBoostStatus {
  if (status === 404) throw new RaBoostContractError('Заказ не найден в текущем аккаунте.');
  const body = readBody(payload);
  if (!body || body.action !== 'STATUS') throw new RaBoostContractError('Статус покупки пока не подтверждён.');
  const orderId = readOrderId(body.orderId);
  if (body.status === 'PENDING' || body.status === 'UNKNOWN') {
    return { status: body.status, ...(typeof body.code === 'string' ? { code: body.code } : {}) };
  }
  if (body.status === 'PAID') {
    if (!orderId) throw new RaBoostContractError('Статус покупки пока не подтверждён.');
    return { status: 'PAID', orderId };
  }
  if (body.status === 'ACTIVE') {
    const activatedAt = readInstant(body.activatedAt), expiresAt = readInstant(body.expiresAt);
    if (!orderId || activatedAt === null || expiresAt === null || expiresAt <= Date.now()) {
      throw new RaBoostContractError('Права РАбусты не подтверждены.');
    }
    return { status: 'ACTIVE', orderId, activatedAt, expiresAt };
  }
  if (body.status === 'CLOSED') {
    if (!orderId) throw new RaBoostContractError('Статус покупки пока не подтверждён.');
    return { status: 'CLOSED', orderId };
  }
  throw new RaBoostContractError('Статус покупки пока не подтверждён.');
}
