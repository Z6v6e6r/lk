import { apiResolveSplitCashBankReturn, type SplitCashBankReturnResult } from "./apiClient";
import { PAYMENT_REF_QUERY_KEY } from "./paymentSync";
import { SPLIT_CASH_JOIN_GAME_QUERY_KEY } from "./splitCashAttempt";

const inflightKey = Symbol.for("padlhub.split-cash-bank-return");
type Inflight = Map<string, Promise<SplitCashBankReturnResult>>;
const globals = globalThis as typeof globalThis & { [key: symbol]: Inflight | undefined };

export function resolveSplitCashBankReturn(paymentRef: string, gameId: string | null): Promise<SplitCashBankReturnResult> {
  const inflight = globals[inflightKey] ??= new Map<string, Promise<SplitCashBankReturnResult>>();
  const key = JSON.stringify([paymentRef, gameId]);
  const existing = inflight.get(key);
  if (existing) return existing;
  const request = apiResolveSplitCashBankReturn(paymentRef, gameId).catch((): SplitCashBankReturnResult => ({
    kind: "pending", message: "Не удалось проверить оплату. Обновите страницу для повторной проверки.",
  })).finally(() => inflight.delete(key));
  inflight.set(key, request);
  return request;
}

export function clearSplitCashBankReturn(paymentRef: string): void {
  const url = new URL(window.location.href);
  if (url.searchParams.get(PAYMENT_REF_QUERY_KEY)?.trim() !== paymentRef) return;
  url.searchParams.delete(PAYMENT_REF_QUERY_KEY);
  url.searchParams.delete(SPLIT_CASH_JOIN_GAME_QUERY_KEY);
  url.searchParams.delete("splitJoin");
  window.history.replaceState(window.history.state, "", url.toString());
}

export const SPLIT_CASH_RELEASED_MESSAGE = "Срок резерва истёк. Подайте новую заявку на участие.";

export function isSplitCashJoinRelease(raw: unknown, gameId: string, paymentRef: string): boolean {
  if (!raw || typeof raw !== "object") return false;
  const body = raw as Record<string, unknown>;
  return body.state === "RELEASED" && body.code === "SPLIT_CASH_JOIN_RELEASED"
    && body.gameId === gameId && body.paymentRef === paymentRef;
}

export const SPLIT_CASH_PENDING_MESSAGE = "Оплата участия пока не подтверждена. Обновите страницу для повторной проверки.";
