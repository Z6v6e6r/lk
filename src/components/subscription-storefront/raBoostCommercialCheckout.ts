import { readAuthToken } from '../../utils/authTokenStorage';
import {
  parseRaBoostPurchaseResponse,
  parseRaBoostStatusResponse,
  RA_BOOST_COMMERCIAL_PATH,
  type RaBoostPurchase,
  type RaBoostStatus,
} from './raBoostCommercialContract';

/**
 * Browser client for the server-owned RA Boost commercial checkout.
 *
 * This is the only RA Boost purchase writer used by the storefront. The route
 * owns the tenant+client+product lock, idempotency and Viva payment/activation
 * evidence. The browser never supplies the product, price or actor identity.
 */
const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{8,200}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

export class RaBoostCheckoutError extends Error {
  constructor(message: string) { super(message); this.name = 'RaBoostCheckoutError'; }
}

const ERROR_MESSAGES: Record<string, string> = {
  RA_BOOST_BASE_SUBSCRIPTION_REQUIRED: 'РАбуста доступен при действующей базовой подписке РА, Резидентство или Дружба.',
  RA_BOOST_ALREADY_ACTIVE: 'РАбуста уже активен. Повторная покупка возможна после окончания текущего срока.',
  RA_BOOST_PRODUCT_UNAVAILABLE: 'Условия РАбусты изменились. Обновите данные и подтвердите предложение.',
  RA_BOOST_RIGHTS_LOCKED: 'Права РАбусты заморожены. Обратитесь в поддержку.',
  RA_BOOST_RIGHTS_UNAVAILABLE: 'Права РАбусты пока не подтверждены. Проверьте статус позже.',
  RA_BOOST_RIGHTS_UNVERIFIED: 'Права РАбусты не подтверждены. Обратитесь в поддержку.',
  RA_BOOST_ATTEMPT_CONFLICT: 'По этому продукту уже есть незавершённая покупка. Проверьте статус перед новой попыткой.',
  RA_BOOST_NEW_ORDERS_DISABLED: 'Оформление РАбусты временно приостановлено. Сохранённые попытки можно проверить.',
  RA_BOOST_CHECKOUT_UNAVAILABLE: 'Оформление РАбусты временно недоступно. Попробуйте позже.',
  RA_BOOST_AUTH_REQUIRED: 'Войдите в аккаунт перед оплатой.',
  RA_BOOST_ACTOR_INVALID: 'Не удалось подтвердить аккаунт. Войдите заново.',
  RA_BOOST_ORDER_NOT_FOUND: 'Заказ не найден в текущем аккаунте.',
  RA_BOOST_PROVIDER_UNKNOWN: 'Платёж отправлен, но результат пока неизвестен. Не повторяйте оплату: проверьте статус.',
};

function errorFrom(status: number, payload: unknown): RaBoostCheckoutError {
  const body = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : null;
  const code = typeof body?.code === 'string' ? body.code : '';
  return new RaBoostCheckoutError(ERROR_MESSAGES[code]
    || (status === 401 ? ERROR_MESSAGES.RA_BOOST_AUTH_REQUIRED
      : 'Не удалось подтвердить результат покупки. Не повторяйте оплату: проверьте статус или обратитесь в поддержку.'));
}

async function post(path: string, body: unknown, idempotencyKey?: string, timeoutMs = 20_000): Promise<{ status: number; payload: unknown }> {
  const token = readAuthToken();
  if (!token) throw new RaBoostCheckoutError(ERROR_MESSAGES.RA_BOOST_AUTH_REQUIRED);
  if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY.test(idempotencyKey)) {
    throw new RaBoostCheckoutError('Не удалось подготовить покупку. Обновите страницу.');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(RA_BOOST_COMMERCIAL_PATH + path, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: token.startsWith('Bearer ') ? token : 'Bearer ' + token,
        ...(idempotencyKey === undefined ? {} : { 'Idempotency-Key': idempotencyKey }),
        'X-Correlation-ID': crypto.randomUUID(),
      },
      body: JSON.stringify(body),
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      signal: controller.signal,
    });
    let payload: unknown = null;
    try { payload = await response.json(); } catch { /* keep null */ }
    return { status: response.status, payload };
  } catch (error) {
    if (error instanceof RaBoostCheckoutError) throw error;
    throw new RaBoostCheckoutError('Не удалось связаться с оформлением. Не повторяйте оплату: проверьте статус или обратитесь в поддержку.');
  } finally {
    clearTimeout(timer);
  }
}

export async function createRaBoostOrder(idempotencyKey: string): Promise<RaBoostPurchase> {
  const result = await post('/purchase', { contractVersion: 1, action: 'PURCHASE' }, idempotencyKey);
  if (result.status !== 200 && result.status !== 202) throw errorFrom(result.status, result.payload);
  try {
    return parseRaBoostPurchaseResponse(result.status, result.payload);
  } catch (error) {
    if (error instanceof Error && error.message) throw new RaBoostCheckoutError(error.message);
    throw error;
  }
}

export async function readRaBoostStatus(orderId: string): Promise<RaBoostStatus> {
  if (!UUID.test(orderId)) throw new RaBoostCheckoutError('Заказ не найден в текущем аккаунте.');
  const result = await post('/status', { contractVersion: 1, action: 'STATUS', orderId });
  if (result.status !== 200) throw errorFrom(result.status, result.payload);
  try {
    return parseRaBoostStatusResponse(result.status, result.payload);
  } catch (error) {
    if (error instanceof Error && error.message) throw new RaBoostCheckoutError(error.message);
    throw error;
  }
}
