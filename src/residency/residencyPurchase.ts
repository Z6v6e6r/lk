export const RESIDENCY_OFFER_KEY = 'residency';
export const RESIDENCY_PRODUCT_ID = '4037a3a3-e551-4f9a-a9db-1410e46b8635';

export function isLegacyResidencyRecoveryRoute(search: string): boolean {
  const params = new URLSearchParams(search);
  const returned = params.getAll('phCheckoutReturn');
  return returned.length === 1 && returned[0] === RESIDENCY_OFFER_KEY
    && !params.has('buyResidency') && !params.has('phResidencyLifecycleReturn') && !params.has('residency');
}
