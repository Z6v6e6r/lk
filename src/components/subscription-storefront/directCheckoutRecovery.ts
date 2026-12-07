import { ORBIT_PRODUCT_ID } from '../../consts/subscriptionProductIds';
import { request, getServ2Origin } from '../../utils/apiClient';
import { TOURNAMENT_SUBSCRIPTION_DIRECT_PRODUCT_IDS } from '../../utils/tournamentSubscriptionCatalog';
import { FRIENDSHIP_TWO_HOURS_PRODUCT_ID } from './catalog';
import { checkoutSessionToken } from './zeroCheckoutSession';

export function isDirectRecoveryProduct(productId: string | null | undefined): productId is string {
  return productId === FRIENDSHIP_TWO_HOURS_PRODUCT_ID || productId === TOURNAMENT_SUBSCRIPTION_DIRECT_PRODUCT_IDS.ra;
}
const uuid = (x: unknown): x is string => typeof x === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
export function isFreshDirectClosure(payload: unknown, productId: string, transactionId: string, version: 1 | 2 | 3 = 1): boolean {
  const matchesVersion = version === 3 ? productId === ORBIT_PRODUCT_ID : isDirectRecoveryProduct(productId);
  if (!matchesVersion || !uuid(transactionId) || !payload || typeof payload !== 'object') return false;
  const body = payload as Record<string, unknown>, proof = body.directCheckoutClosure as Record<string, unknown> | null;
  if (body.ok !== true || !proof || Array.isArray(proof) || proof.version !== version || version === 2 && productId !== TOURNAMENT_SUBSCRIPTION_DIRECT_PRODUCT_IDS.ra || proof.productId !== productId
    || proof.transactionId !== transactionId || proof.state !== 'PROVIDER_CARD_EXPIRED_UNPAID'
    || proof.closed !== true || proof.paid !== false || version === 3 && proof.archived !== true || (version === 1 ? !uuid(proof.operationId) : proof.operationId !== undefined)
    || !freshVerificationTime(proof.verifiedAt)) return false;
  return true;
}

/** The backend rechecks current owner, provider card and money; this POST only reads. */
export function readClosedDirectCheckout(productId: string, transactionId: string, canProceed: () => boolean): Promise<boolean> {
  if (!isDirectRecoveryProduct(productId)) return Promise.resolve(false);
  return readClosure(productId, transactionId, canProceed, productId === TOURNAMENT_SUBSCRIPTION_DIRECT_PRODUCT_IDS.ra ? 2 : 1);
}

/** Archive only the original Orbit invoice once Viva confirms expiry. */
export async function readClosedOrbitCheckout(transactionId: string, canProceed: () => boolean): Promise<boolean> {
  const payload = await readProof(ORBIT_PRODUCT_ID, transactionId, canProceed, 3);
  return canProceed() && isFreshDirectClosure(payload, ORBIT_PRODUCT_ID, transactionId, 3);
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

async function readProof(productId: string, transactionId: string, canProceed: () => boolean, version: 1 | 2 | 3): Promise<unknown> {
  const token = checkoutSessionToken();
  const current = () => !!token && checkoutSessionToken() === token && canProceed();
  if (!uuid(transactionId) || !current()) return null;
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 16000);
  const read = (requestVersion: 1 | 2 | 3) => request<unknown>('/lk/tournaments/summer-subscription/confirm', {
    method: 'POST', baseUrl: getServ2Origin() || '', auth: false, headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ directCheckoutRecoveryVersion: requestVersion, transactionId }),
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
    return !result.error && result.status === 200
      && (version === 3 || isFreshDirectClosure(result.data, productId, transactionId, version)) ? result.data : null;
  } finally { clearTimeout(timer); }
}
