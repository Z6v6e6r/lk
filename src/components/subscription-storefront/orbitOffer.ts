import { ORBIT_PRODUCT_ID } from '../../consts/subscriptionProductIds.ts';

export const ORBIT_OFFER_KEY = 'orbit';
export const ORBIT_PATH = '/orbit';
const ORBIT_CHECKOUT_RETURN_PARAM = 'phCheckoutReturn';
// Keep the published terms until Viva scope and booking enforcement are installed together.
export const ORBIT_V7_TERMS = import.meta.env?.VITE_ORBIT_V7_TERMS === 'true';
const ORBIT_LEGACY_PRICE_MINOR = 1_490_000;
const ORBIT_V7_PRICE_MINOR = 1_480_000;
const ORBIT_V7_DIRECTIONS = [2617, 2680, 2744, 3070, 3284, 3685, 3686, 3687, 3935, 4588, 5278, 5280, 5549, 5550, 5551];
export const ORBIT_PRICE_MINOR = ORBIT_V7_TERMS ? ORBIT_V7_PRICE_MINOR : ORBIT_LEGACY_PRICE_MINOR;
export const ORBIT_STUDIOS = [
  { id: '0ee051b1-53e2-443f-941c-9168e7b22245', name: 'Люберцы' },
  { id: '1ea77cbf-bc36-49a1-96d6-f35c216a409b', name: 'Питер' },
  { id: '3b52e87f-33bb-436b-a1e3-19a3b62b4ed2', name: 'Котельники' },
  { id: '588b6151-f4f5-47d9-9449-80edf8cbc748', name: 'Ясенево' },
  { id: 'b44f9ebe-8f2d-47d0-abc5-7fdafaabc86f', name: 'Щербинка' },
] as const;

export const isOrbitStorefront = (pathname: string) => pathname === ORBIT_PATH || pathname === '/orbit/';

function exactScope(rows: unknown, expected: readonly (string | number)[]): boolean {
  if (!Array.isArray(rows) || rows.length !== expected.length) return false;
  const ids = rows.map(row => row?.id);
  return expected.every(id => ids.includes(id));
}

export function parseOrbitProductQuote(value: unknown, revisedTerms = ORBIT_V7_TERMS): { priceMinor: number; activationDays: number } {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Orbit unavailable');
  const product = value as Record<string, unknown>;
  const priceMinor = revisedTerms ? ORBIT_V7_PRICE_MINOR : ORBIT_LEGACY_PRICE_MINOR;
  const directions = revisedTerms ? ORBIT_V7_DIRECTIONS : [4588];
  if (product.id !== ORBIT_PRODUCT_ID || product.cost !== priceMinor
    || (product.discountPrice ?? product.cost) !== priceMinor
    || product.validityDays !== 30 || product.validityMonths !== null || product.visits !== 30
    || product.activationDays !== 1 || product.freezingDays !== 0
    || product.type !== 'GROUP' || product.variant !== 'BY_VISITS' || product.appliesTo !== 'BOOKING'
    || product.onlyInternalSale === true || ('showToUser' in product && product.showToUser !== true)
    || ('productType' in product && product.productType !== 'SUBSCRIPTION')
    || product.hasStudioLimitation !== true || !exactScope(product.availableStudios, ORBIT_STUDIOS.map(studio => studio.id))
    || product.hasDirectionLimitation !== true || !exactScope(product.availableDirections, directions)
    || product.hasTypeLimitation !== true || !exactScope(product.availableTypes, [605, 839, 847, 1013, 1613, 2349])
    || product.hasDayLimitation !== false || product.hasTimeRangeLimitation !== false || product.hasDayTimeLimitation !== false) {
    throw new Error('Orbit product terms mismatch');
  }
  return { priceMinor, activationDays: 1 };
}

/** Remove only our bank-return marker after the buyer has acted on the saved payment. */
export function clearOrbitCheckoutReturn(): void {
  const url = new URL(window.location.href);
  const values = url.searchParams.getAll(ORBIT_CHECKOUT_RETURN_PARAM);
  if (values.length !== 1 || values[0] !== ORBIT_OFFER_KEY) return;
  url.searchParams.delete(ORBIT_CHECKOUT_RETURN_PARAM);
  url.searchParams.delete('buy');
  window.history.replaceState(window.history.state, '', url.href);
}
