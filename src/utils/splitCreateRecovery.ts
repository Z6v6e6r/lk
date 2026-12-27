import type { ApiError, ApiResult } from './apiClient';

export interface SplitCreateResultBinding {
  operationId: string;
  paymentRef: string;
  clientSubscriptionId: string;
  studioId: string;
  roomId: string;
  fromTime: string;
  toTime: string;
}
type Result = ApiResult<unknown>;
export const SPLIT_CREATE_RECOVERY_DELAYS_MS = [0, 1200, 2200, 3500, 5000] as const;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const uuid = (value: unknown): value is string => typeof value === 'string'
  && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
const PADEL_SPLIT_AMBIGUOUS_STATES = new Set([
  'PENDING_CONFIRMATION',
  'SUBSCRIPTION_ENTITLEMENT_CONFIRMATION_PENDING',
  'SUBSCRIPTION_ENTITLEMENT_CONFIRM_PENDING',
  'SUBSCRIPTION_BOOKING_CONFIRMED_RECONCILIATION_REQUIRED',
  'SUBSCRIPTION_ENTITLEMENT_CONFIRMED_RECONCILIATION_REQUIRED',
]);

export function hasPadelSplitAmbiguousState(value: unknown, seen = new Set<unknown>()): boolean {
  if (!value || seen.has(value)) return false;
  if (typeof value === 'string') {
    return PADEL_SPLIT_AMBIGUOUS_STATES.has(value.trim().toUpperCase());
  }
  if (typeof value !== 'object') return false;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => hasPadelSplitAmbiguousState(item, seen));
  }
  return ['code', 'state', 'reasonCode', 'details', 'raw', 'error', 'data']
    .some((key) => hasPadelSplitAmbiguousState((value as Record<string, unknown>)[key], seen));
}

export function isSplitCreateVivaTokenRefreshRefusal(error: ApiError | null): boolean {
  // Only the split CREATE router's direct refusal before any booking writes is safe to retry.
  const raw = error?.raw;
  return error?.status === 503 && record(raw) && typeof raw.error === 'string'
    && Object.keys(raw).length === 2 && record(raw.details) && Object.keys(raw.details).length === 2
    && raw.details.code === 'VIVA_SERVICE_TOKEN_REFRESH_IN_PROGRESS'
    && raw.details.retryAfterSeconds === 1;
}

export function isSplitCreatePreDispatchRefusal(error: ApiError | null, operationId?: string): boolean {
  const raw = error?.raw;
  return error?.status === 409 && record(raw) && record(raw.details)
    && raw.details.code === 'RESIDENCY_CREATE_REJECTED_BEFORE_DISPATCH'
    && typeof raw.details.operationId === 'string'
    && (!operationId || raw.details.operationId === operationId);
}

export function isAmbiguousSplitCreate(result: Result): boolean {
  if (result.status === 503 && isSplitCreateVivaTokenRefreshRefusal(result.error)) return false;
  if (result.status === null || (result.status >= 500) || result.status === 408) return true;
  if (result.error) return hasPadelSplitAmbiguousState(result.error.raw);
  const data = record(result.data) && record(result.data.data) ? result.data.data : result.data;
  return !record(data) || (data.state != null && !['CONFIRMED', 'FULL_PRICE_WITHOUT_SUBSCRIPTION'].includes(String(data.state)))
    || !uuid(data.exerciseId) || !uuid(data.bookingId)
    || !['subscription', 'one_time'].includes(String(data.selectedPaymentMode))
    || typeof data.toPayMinor !== 'number' || !Number.isSafeInteger(data.toPayMinor) || data.toPayMinor < 0;
}
export function confirmedSplitCreateResult(value: unknown, binding: SplitCreateResultBinding): boolean {
  if (!record(value) || value.schemaVersion !== 1 || value.recovery !== 'SPLIT_CREATE_RESULT_V1'
    || value.state !== 'CONFIRMED' || value.mode !== 'create' || value.selectedPaymentMode !== 'subscription'
    || !Object.entries(binding).filter(([key]) => key !== 'paymentRef').every(([key, expected]) => value[key] === expected)
    || !(value.referenceSource === 'STORED_RECEIPT' && typeof value.paymentRef === 'string'
        && /^[A-Za-z0-9._:-]{1,200}$/.test(value.paymentRef)
      || value.referenceSource === 'LEGACY_OPERATION' && value.paymentRef === null && value.toPayMinor === 0)
    || !uuid(value.exerciseId) || !uuid(value.bookingId)
    || typeof value.toPayMinor !== 'number' || !Number.isSafeInteger(value.toPayMinor)
    || typeof value.shareAmountMinor !== 'number' || !Number.isSafeInteger(value.shareAmountMinor)
    || value.shareAmountMinor < 0 || value.shareAmountMinor > 1_000_000 || value.shareAmount !== value.shareAmountMinor / 100
    || value.toPayMinor < 0 || value.toPayMinor > 1_000_000 || value.toPay !== value.toPayMinor / 100) return false;
  if (value.toPayMinor === 0) return value.settlementState === 'CONFIRMED' && !value.paymentUrl && !value.transactionId;
  try {
    const url = new URL(String(value.paymentUrl));
    return value.settlementState === 'PAYMENT_REQUIRED' && uuid(value.transactionId)
      && url.protocol === 'https:' && !url.username && !url.password;
  } catch { return false; }
}

export const pendingSplitCreateResult = (operationId: string): Result => ({ data: {
  state: 'PENDING_CONFIRMATION', operationId, code: 'SPLIT_CREATE_RESULT_UNCONFIRMED',
  message: 'Создание отправлено. Подтверждение пока не получено. Проверьте результат этой попытки — повторное создание не требуется.',
}, error: null, status: 202 });

export function waitForSplitCreateResult(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => { clearTimeout(timer); reject(new DOMException('Cancelled', 'AbortError')); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });
}

export async function recoverSplitCreateResult(
  binding: SplitCreateResultBinding,
  read: (remainingMs: number) => Promise<Result>,
  options: { signal?: AbortSignal; session: () => string | null; delaysMs?: readonly number[];
    wait?: (ms: number, signal?: AbortSignal) => Promise<void>; now?: () => number } ,
): Promise<Result> {
  const session = options.session();
  const current = () => !!session && options.session() === session && !options.signal?.aborted;
  const stopped = (): Result => ({ data: null, status: 409, error: { status: 409,
    message: 'Проверка остановлена. Откройте бронирования в личном кабинете.', raw: { code: 'SPLIT_CREATE_RESULT_CANCELLED' } } });
  const now = options.now ?? Date.now;
  const deadline = now() + 60000;
  let invoiceReview = false;
  for (const delay of options.delaysMs ?? SPLIT_CREATE_RECOVERY_DELAYS_MS) {
    if (!current()) return stopped();
    if (now() + delay >= deadline) break;
    try { await (options.wait ?? waitForSplitCreateResult)(delay, options.signal); }
    catch { return stopped(); }
    if (!current()) return stopped();
    let result: Result;
    try { result = await read(Math.min(10000, Math.max(1, deadline - now()))); }
    catch { if (!current()) return stopped(); continue; }
    if (!current()) return stopped();
    const proof = result.error?.raw;
    if (result.status === 409 && result.error?.status === 409 && record(proof)
      && Object.keys(proof).length === 10 && proof.schemaVersion === 1 && proof.recovery === 'SPLIT_CREATE_RESULT_V1'
      && proof.code === 'SPLIT_CREATE_CANCELLED' && proof.state === 'CANCELLED'
      && proof.operationId === binding.operationId && proof.clientSubscriptionId === binding.clientSubscriptionId
      && proof.studioId === binding.studioId && proof.roomId === binding.roomId
      && proof.fromTime === binding.fromTime && proof.toTime === binding.toTime) {
      return { status: 409, data: null, error: { status: 409,
        message: 'Предыдущая игра отменена. Проверьте свободное время и стоимость перед новым созданием.',
        verifiedSplitCancellation: true, raw: { code: 'SPLIT_CREATE_CANCELLED', operationId: binding.operationId } } };
    }
    if (result.status === 401 || result.status === 403) return result;
    if (!result.error && result.status === 200 && confirmedSplitCreateResult(result.data, binding)) {
      const data = result.data as Record<string, unknown>;
      return { ...result, data: { ...data, paymentRef: data.referenceSource === 'STORED_RECEIPT' ? data.paymentRef : binding.paymentRef } };
    }
    if (result.status === 202 && record(result.data)
      && result.data.schemaVersion === 1 && result.data.recovery === 'SPLIT_CREATE_RESULT_V1'
      && result.data.state === 'PENDING_CONFIRMATION' && result.data.operationId === binding.operationId
      && (result.data.code === 'SPLIT_CREATE_INVOICE_NOT_FOUND' || result.data.code === 'SPLIT_CREATE_INVOICE_REVIEW')) {
      // Keep polling for a delayed invoice. Never pass provider text or links through.
      invoiceReview = true;
    }
    // A missing/newer backend never falls through to POST. Keep the attempt unresolved.
    if (result.status === 404 || result.status === 405) break;
  }
  if (invoiceReview) return { status: 202, error: null, data: {
    state: 'PENDING_CONFIRMATION', operationId: binding.operationId, code: 'SPLIT_CREATE_INVOICE_REVIEW',
  } };
  return pendingSplitCreateResult(binding.operationId);
}

interface AttemptStorage { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem?(key: string): void }
// Persist only opaque attempt/ref pairs, never profile, target or token. An entry
// survives reload until the LK card is saved; it never authorizes another CREATE.
export class SplitCreateAttempts {
  // Base IDs contain two base36 uint32s (at most 14 characters). A longer
  // suffix keeps successors distinct from ordinary CREATEs across tabs.
  private readonly retired = new Set<string>();
  private readonly suffix = 'retry0000000000';
  resolve(base: string): string {
    let candidate = base;
    // A persisted ref may only resume GET. Never trust a storage marker
    // to authorize a fresh POST, even if an earlier tab saw a cancellation.
    for (let id = base; id.length <= 116; id += this.suffix) {
      if (this.has(id)) return id;
      if (id === candidate && this.retired.has(id)) candidate = id + this.suffix;
    }
    return candidate;
  }
  retire(operationId: string, ref: string): boolean {
    if (this.paymentRef(operationId) !== ref) return false;
    this.retired.add(operationId);
    this.complete(operationId);
    return true;
  }
  private readonly refs = new Map<string, string>();
  private readonly storage: AttemptStorage | null;
  private readonly key = 'lk_split_create_attempt_refs_v1:';
  private storageWritable = true;
  constructor(storage: AttemptStorage | null = null) { this.storage = storage; }
  private sync(operationId: string): void {
    if (!this.storage || !this.storageWritable) return;
    let raw: string | null;
    try { raw = this.storage.getItem(this.key + operationId); } catch { this.storageWritable = false; return; }
    if (!raw) { this.refs.delete(operationId); return; }
    if (raw.length > 512) throw new Error('SPLIT_CREATE_JOURNAL_INVALID');
    let value: unknown;
    try { value = JSON.parse(raw); } catch { throw new Error('SPLIT_CREATE_JOURNAL_INVALID'); }
    if (typeof value !== 'string' || !/^[A-Za-z0-9._:-]{1,200}$/.test(value)) {
      throw new Error('SPLIT_CREATE_JOURNAL_INVALID');
    }
    this.refs.set(operationId, value);
  }
  private persist(operationId: string): void {
    if (!this.storage || !this.storageWritable) return;
    try {
      const ref = this.refs.get(operationId);
      if (ref) this.storage.setItem(this.key + operationId, JSON.stringify(ref));
      else if (this.storage.removeItem) this.storage.removeItem(this.key + operationId);
      else this.storage.setItem(this.key + operationId, '');
    }
    catch { this.storageWritable = false; /* Never replace newer memory with stale persisted refs. */ }
  }
  begin(operationId: string, paymentRef: string): { paymentRef: string; recoveryOnly: boolean } {
    this.sync(operationId);
    const existing = this.refs.get(operationId);
    if (existing) return { paymentRef: existing, recoveryOnly: true };
    if (operationId.length > 116 || (operationId.endsWith(this.suffix)
      && !this.retired.has(operationId.slice(0, -this.suffix.length)))) {
      return { paymentRef: '', recoveryOnly: true };
    }
    if (this.refs.size >= 64) throw new Error('SPLIT_CREATE_PENDING_LIMIT');
    this.refs.set(operationId, paymentRef);
    this.persist(operationId);
    return { paymentRef, recoveryOnly: false };
  }
  complete(operationId: string): void { this.refs.delete(operationId); this.persist(operationId); }
  completeIfMatches(operationId: string, paymentRef: string): boolean {
    const currentRef = this.paymentRef(operationId);
    if (currentRef === undefined) return true;
    if (currentRef !== paymentRef) return false;
    this.complete(operationId);
    return true;
  }
  adopt(operationId: string, paymentRef: string): void { this.refs.set(operationId, paymentRef); this.persist(operationId); }
  has(operationId: string): boolean { this.sync(operationId); return this.refs.has(operationId); }
  paymentRef(operationId: string): string | undefined { this.sync(operationId); return this.refs.get(operationId); }
}
