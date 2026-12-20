import { ORBIT_PRODUCT_ID, RA_BOOST_PRODUCT_ID } from '../../consts/subscriptionProductIds';
import { request, getServ2Origin } from '../../utils/apiClient';
import { TOURNAMENT_SUBSCRIPTION_DIRECT_PRODUCT_IDS } from '../../utils/tournamentSubscriptionCatalog';
import { FRIENDSHIP_MONTHLY_PRODUCT_ID, FRIENDSHIP_TWO_HOURS_PRODUCT_ID } from './catalog';
import { RESIDENCY_PRODUCT_ID } from '../../residency/residencyPurchase';
import { checkoutSessionToken } from './zeroCheckoutSession';

export function isDirectRecoveryProduct(productId: string | null | undefined): productId is string {
  return productId === FRIENDSHIP_TWO_HOURS_PRODUCT_ID || productId === TOURNAMENT_SUBSCRIPTION_DIRECT_PRODUCT_IDS.ra;
}
export function isSubHabDirectRecoveryProduct(productId: string | null | undefined): productId is string {
  return productId === RESIDENCY_PRODUCT_ID || productId === RA_BOOST_PRODUCT_ID
    || productId === TOURNAMENT_SUBSCRIPTION_DIRECT_PRODUCT_IDS.energy5 || isDirectRecoveryProduct(productId);
}
const uuid = (x: unknown): x is string => typeof x === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
export function isFreshDirectClosure(payload: unknown, productId: string, transactionId: string, version: 1 | 2 | 3 | 4 = 1, amountMinor?: number): boolean {
  const matchesVersion = version === 4 ? isSubHabDirectRecoveryProduct(productId)
    : version === 3 ? productId === ORBIT_PRODUCT_ID : isDirectRecoveryProduct(productId);
  if (!matchesVersion || !uuid(transactionId) || !payload || typeof payload !== 'object') return false;
  const body = payload as Record<string, unknown>, proof = body.directCheckoutClosure as Record<string, unknown> | null;
  if (body.ok !== true || !proof || Array.isArray(proof) || proof.version !== version || version === 2 && productId !== TOURNAMENT_SUBSCRIPTION_DIRECT_PRODUCT_IDS.ra || proof.productId !== productId
    || proof.transactionId !== transactionId || proof.state !== 'PROVIDER_CARD_EXPIRED_UNPAID'
    || proof.closed !== true || proof.paid !== false || version >= 3 && proof.archived !== true
    || version === 4 && (!Number.isSafeInteger(amountMinor) || !amountMinor || amountMinor < 0 || proof.amountMinor !== amountMinor) || (version === 1 ? !uuid(proof.operationId) : proof.operationId !== undefined)
    || !freshVerificationTime(proof.verifiedAt)) return false;
  return true;
}

/** The backend rechecks current owner, provider card and money; this POST only reads. */
export function readClosedDirectCheckout(productId: string, transactionId: string, canProceed: () => boolean): Promise<boolean> {
  if (!isDirectRecoveryProduct(productId)) return Promise.resolve(false);
  return readClosure(productId, transactionId, canProceed, productId === TOURNAMENT_SUBSCRIPTION_DIRECT_PRODUCT_IDS.ra ? 2 : 1);
}

export async function readOrbitCheckoutState(transactionId: string, canProceed: () => boolean) {
  return readArchivedCheckoutState(ORBIT_PRODUCT_ID, transactionId, canProceed, 3);
}

export async function readSubHabCheckoutState(productId: string, transactionId: string, amountMinor: number, canProceed: () => boolean, includeLink: boolean) {
  if (!isSubHabDirectRecoveryProduct(productId) || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) return null;
  return readArchivedCheckoutState(productId, transactionId, canProceed, 4, amountMinor, includeLink);
}

async function readArchivedCheckoutState(productId: string, transactionId: string, canProceed: () => boolean, version: 3 | 4, amountMinor?: number, includeLink?: boolean) {
  const payload = await readProof(productId, transactionId, canProceed, version, amountMinor, includeLink);
  if (!canProceed()) return null;
  if (isFreshDirectClosure(payload, productId, transactionId, version, amountMinor)) return { state: 'closed' as const };
  return readActiveProof(payload, productId, transactionId, version, amountMinor);
}

export async function readStorefrontCheckoutClosure(input: {
  productId: string; transactionId: string; amountMinor: number; paymentRef?: string;
  action: 'status' | 'resume' | 'cancel';
}, canProceed: () => boolean) {
  const { productId, transactionId, amountMinor, paymentRef, action } = input;
  if (!(paymentRef ? productId === FRIENDSHIP_MONTHLY_PRODUCT_ID && uuid(paymentRef.slice(5)) && paymentRef.startsWith('zero-')
    : isSubHabDirectRecoveryProduct(productId)) || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) return null;
  const payload = await readProof(productId, transactionId, canProceed, 5, amountMinor, undefined, { paymentRef, action });
  if (!canProceed() || !payload || typeof payload !== 'object') return null;
  const body = payload as Record<string, unknown>;
  function matches(value: unknown): value is Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const proof = value as Record<string, unknown>;
    return body.ok === true && proof.version === 5 && proof.transactionId === transactionId
      && proof.productId === productId && proof.amountMinor === amountMinor && proof.paymentRef === paymentRef
      && freshVerificationTime(proof.verifiedAt);
  }
  const closure = body.checkoutClosure;
  if (matches(closure) && closure.state === 'PROVIDER_CARD_EXPIRED_UNPAID' && closure.closed === true && closure.paid === false
    && (paymentRef ? closure.reservationReleased === true : closure.reservationReleased === undefined && closure.archived === true)) return { state: 'closed' as const };
  if (matches(body.checkoutCancellationPending)) return { state: 'cancel-pending' as const };
  if (action === 'cancel' && matches(body.checkoutCancellationUnavailable)) return { state: 'cancel-unavailable' as const };
  return action === 'resume' && matches(body.directCheckoutActive)
    ? readActiveProof(payload, productId, transactionId, 5, amountMinor) : null;
}

function readActiveProof(payload: unknown, productId: string, transactionId: string, version: 3 | 4 | 5, amountMinor?: number) {
  if (!payload || typeof payload !== 'object') return null;
  const body = payload as Record<string, unknown>, proof = body.directCheckoutActive as Record<string, unknown> | null;
  if (body.ok !== true || !proof || Array.isArray(proof) || proof.version !== version || proof.productId !== productId
    || proof.transactionId !== transactionId || proof.state !== 'PROVIDER_CARD_ACTIVE_UNPAID' || proof.paid !== false
    || version >= 4 && proof.amountMinor !== amountMinor
    || !freshVerificationTime(proof.verifiedAt) || typeof proof.expiresAt !== 'string'
    || !/(?:Z|[+-]\d\d:\d\d)$/.test(proof.expiresAt) || !(Date.parse(proof.expiresAt) > Date.now())
    || typeof proof.paymentUrl !== 'string' || !/^https:\/\/pay\.vivacrm\.ru\/[A-Za-z0-9_/?=&.%~-]+$/.test(proof.paymentUrl)) return null;
  return { state: 'active' as const, paymentUrl: proof.paymentUrl };
}

function freshVerificationTime(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const age = Date.now() - Date.parse(value);
  return /Z$/.test(value) && age >= -5000 && age <= 30000;
}

async function readClosure(productId: string, transactionId: string, canProceed: () => boolean, version: 1 | 2): Promise<boolean> {
  const payload = await readProof(productId, transactionId, canProceed, version);
  // A v2 request can fall back to the exact historical v1 proof only on an explicit version rejection.
  return canProceed() && (isFreshDirectClosure(payload, productId, transactionId, version)
    || version === 2 && isFreshDirectClosure(payload, productId, transactionId, 1));
}

async function readProof(productId: string, transactionId: string, canProceed: () => boolean, version: 1 | 2 | 3 | 4 | 5, amountMinor?: number, includeLink?: boolean, closure?: {paymentRef?: string; action: string}): Promise<unknown> {
  const token = checkoutSessionToken();
  const current = () => !!token && checkoutSessionToken() === token && canProceed();
  if (!uuid(transactionId) || !current()) return null;
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 16000);
  const read = (requestVersion: 1 | 2 | 3 | 4 | 5) => request<unknown>('/lk/tournaments/summer-subscription/confirm', {
    method: 'POST', baseUrl: getServ2Origin() || '', auth: false, headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ directCheckoutRecoveryVersion: requestVersion, transactionId,
      ...(requestVersion === 4 ? { productId, amountMinor, includeLink } : {}),
      ...(requestVersion === 5 ? { productId, amountMinor, ...closure } : {}) }),
    retries: 0, dedupe: false, cache: 'no-store', cacheTtlMs: 0, signal: controller.signal,
  });
  try {
    const result = await read(version);
    if (!current()) return null;
    const raw = result.error?.raw;
    // An installed v1 backend explicitly rejects the new version before it
    // reads Viva. Only that response allows the exact frozen-proof lookup.
    if (version === 2 && result.status === 400 && raw && typeof raw === 'object'
      && 'code' in raw && raw.code === 'INVALID_CHECKOUT_RECOVERY') {
      const legacy = await read(1);
      return current() && !legacy.error && legacy.status === 200 && isFreshDirectClosure(legacy.data, productId, transactionId, 1) ? legacy.data : null;
    }
    if (result.error || result.status !== 200) return null;
    if ((version === 1 || version === 2) && !isFreshDirectClosure(result.data, productId, transactionId, version)) return null;
    return result.data;
  } finally { clearTimeout(timer); }
}
