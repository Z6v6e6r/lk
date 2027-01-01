import { ORBIT_PRODUCT_ID } from '../../consts/subscriptionProductIds.ts';

export const ORBIT_OFFER_KEY = 'orbit';
export const ORBIT_PATH = '/orbit';
const ORBIT_CHECKOUT_RETURN_PARAM = 'phCheckoutReturn';
export const ORBIT_PRICE_MINOR = 1_480_000;
export const ORBIT_STUDIOS = [
  { id: '0ee051b1-53e2-443f-941c-9168e7b22245', name: 'Люберцы' },
  { id: '1ea77cbf-bc36-49a1-96d6-f35c216a409b', name: 'Питер' },
  { id: '3b52e87f-33bb-436b-a1e3-19a3b62b4ed2', name: 'Котельники' },
  { id: '588b6151-f4f5-47d9-9449-80edf8cbc748', name: 'Ясенево' },
  { id: 'b44f9ebe-8f2d-47d0-abc5-7fdafaabc86f', name: 'Щербинка' },
] as const;

export const isOrbitStorefront = (pathname: string) => pathname === ORBIT_PATH || pathname === '/orbit/';

// Booking eligibility belongs to Viva and CUP. Only confirm the advertised sale here.
export function parseOrbitProductQuote(value: unknown): { priceMinor: number; activationDays: number } {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Orbit unavailable');
  const product = value as Record<string, unknown>;
  if (product.id !== ORBIT_PRODUCT_ID || product.cost !== ORBIT_PRICE_MINOR
    || (product.discountPrice ?? product.cost) !== ORBIT_PRICE_MINOR
    || ('currency' in product && product.currency !== 'RUB')
    || product.validityDays !== 30 || product.visits !== 30 || product.activationDays !== 1
    || product.onlyInternalSale === true || ('showToUser' in product && product.showToUser !== true)
    || ('productType' in product && product.productType !== 'SUBSCRIPTION')) {
    throw new Error('Orbit product terms mismatch');
  }
  return { priceMinor: ORBIT_PRICE_MINOR, activationDays: 1 };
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
