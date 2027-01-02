import { IS_DEV_RELEASE_CHANNEL } from '../../consts/api_config';
import { apiConfirmTournamentSubscriptionPurchase } from '../../utils/apiClient';
import { hasVerifiedCheckoutReset } from './zeroCheckoutCustody';
import { readStorefrontCheckoutClosure } from './directCheckoutRecovery';

export const uuid = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
export const retry = {
  status: 'pending' as const,
  message: 'Не удалось сверить предыдущий счёт. Не платите повторно. Проверьте подписки в личном кабинете или обратитесь в поддержку.',
};
const cleared = { status: 'restart' as const, message: 'Срок счёта истёк. Списания не было.' };
export const idle = { status: 'idle' as const, message: '' };
const paid = { status: 'paid' as const, message: 'Оплата подтверждена. Подписка в личном кабинете.' };
const active = { status: 'active' as const, message: 'Можно продолжить оплату по прежнему счёту.' };
export type Input = { offer: string; paymentRef?: string; transactionId?: string; amountMinor?: number };
export type InvoiceIdentity = { transactionId: string; amountMinor: number };
export type Result =
  | typeof retry
  | typeof cleared
  | typeof idle
  | typeof paid
  | (typeof active & InvoiceIdentity)
  | { status: 'pending'; message: string; reviewOnly?: true }
  | ({ status: 'redirect'; paymentUrl: string } & InvoiceIdentity);
export async function read(
  input: Input,
  productId: string,
  token: string,
  resume: boolean,
  current: () => boolean,
  allowArchiveLookup = false
): Promise<Result> {
  if (!current() || IS_DEV_RELEASE_CHANNEL) return retry;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15500);
  try {
    const response = await fetch('https://padlhub.su/api/subscriptions/checkout-status', {
      method: 'POST',
      credentials: 'omit',
      ...(input.offer === 'residency' && !resume ? { keepalive: true } : {}),
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ version: 1, ...input, resume }),
    });
    if (!current() || response.status !== 200) return retry;
    const r = await response.json();
    // A manually reconciled attempt has no Viva ID. Only its archived owner receipt
    // can release the exact pending pair. Never infer closure from an HTTP failure.
    if (allowArchiveLookup && current() && r?.state === 'unavailable' && Object.keys(r).length === 1
      && input.offer === 'friendship' && input.transactionId === undefined
      && input.paymentRef?.startsWith('zero-') && uuid(input.paymentRef.slice(5))
      && input.amountMinor !== undefined && Number.isSafeInteger(input.amountMinor) && input.amountMinor > 0) {
      const result = await apiConfirmTournamentSubscriptionPurchase(input.paymentRef, {
        counterKey: 'friendship', planType: 'friendship',
      });
      const sale = result.data;
      const proof = sale?.checkoutReset as Record<string, unknown> | undefined;
      if (current() && !result.error && sale?.paymentRef === input.paymentRef && sale.counterKey === 'friendship'
        && sale.status === 'FAILED' && sale.failed === true && sale.paid === false
        && sale.paymentUrl === null && sale.transactionId === null
        && proof?.version === 1 && proof.state === 'VERIFIED_NO_INVOICE'
        && proof.paymentRef === input.paymentRef && proof.productId === productId
        && proof.amountMinor === input.amountMinor && typeof proof.verifiedAt === 'string'
        && Date.parse(proof.verifiedAt) <= Date.now()) {
        return { status: 'restart', message: 'Счёт не был создан. Введите промокод и подтвердите покупку заново.' };
      }
      return retry;
    }
    if (
      !current() ||
      r?.version !== 1 ||
      r.offer !== input.offer ||
      r.productId !== productId ||
      r.paymentRef !== input.paymentRef ||
      !uuid(r.transactionId) ||
      (input.transactionId !== undefined && r.transactionId !== input.transactionId) ||
      !Number.isSafeInteger(r.amountMinor) ||
      r.amountMinor < 0 ||
      (input.amountMinor !== undefined && r.amountMinor !== input.amountMinor) ||
      !(Math.abs(Date.now() - Date.parse(r.checkedAt)) < 120000)
    )
      return retry;
    if (r.state === 'active' && r.amountMinor > 0 && Date.parse(r.expiresAt) > Date.now()) {
      const identity = { transactionId: r.transactionId, amountMinor: r.amountMinor };
      if (!resume) return { ...active, ...identity };
      if (
        typeof r.paymentUrl === 'string' &&
        /^https:\/\/pay\.vivacrm\.ru\/[A-Za-z0-9_/?=&.%~-]{1,4032}$/.test(r.paymentUrl)
      )
        return { status: 'redirect', paymentUrl: r.paymentUrl, ...identity };
    }
    if (r.paymentUrl !== undefined) return retry;
    if (r.state === 'paid') return paid;
    if (r.state === 'paid-review')
      return {
        status: 'pending', reviewOnly: true,
        message: 'Оплата получена. Проверяем выдачу подписки. Повторно платить не нужно.',
      };
    if (r.state === 'review')
      return {
        status: 'pending', reviewOnly: true,
        message: 'Срок счёта истёк. Проверяем статус платежа. Повторно платить не нужно.',
      };
    if (r.state !== 'closed' || r.amountMinor <= 0) return retry;
    if (r.monthlyOwner === true) {
      if (input.offer !== 'friendship' || !input.paymentRef?.startsWith('zero-')) return retry;
      // CUP may observe expiry before the quota owner has committed its release.
      if (r.reservationReleased === true) return cleared;
      if (r.reservationReleased !== false || !current()) return retry;
      const result = await apiConfirmTournamentSubscriptionPurchase(input.paymentRef, {
        counterKey: 'friendship',
        planType: 'friendship',
      });
      return current() &&
        !result.error &&
        result.data?.transactionId === r.transactionId &&
        hasVerifiedCheckoutReset(result.data, input.paymentRef, 'friendship')
        ? cleared
        : retry;
    }
    // The existing owner must acknowledge release of a managed monthly hold.
    if (input.paymentRef?.startsWith('zero-') || (!input.paymentRef && input.offer !== 'friendship')) {
      const proof = await readStorefrontCheckoutClosure(
        {
          productId,
          transactionId: r.transactionId,
          ...(input.paymentRef ? { paymentRef: input.paymentRef } : {}),
          amountMinor: r.amountMinor,
          action: 'status',
        },
        current
      );
      if (!current() || proof?.state !== 'closed') return retry;
    }
    return cleared;
  } finally {
    clearTimeout(timer);
  }
}

// The first navigation uses the same ownership, amount, expiry and URL checks as a resume.
export function readCreatedInvoice(
  offer: string,
  productId: string,
  transactionId: string,
  amountMinor: number,
  token: string,
  current: () => boolean
) {
  return read({ offer, transactionId, amountMinor }, productId, token, true, current);
}
