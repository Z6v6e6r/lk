export const RESIDENCY_OFFER_KEY = 'residency';
export const RESIDENCY_PRODUCT_ID = '4037a3a3-e551-4f9a-a9db-1410e46b8635';

/** The approved residency cover (variant B) is sold only through /sub_hab. A legacy
 *  `?buyResidency=1` link therefore hands the visitor over to that single entry; a bank
 *  return stays on the current page so the receipt owner can resume it.
 */
export function residencyLegacyEntryHandover(pathname: string, search: string): string | null {
  const params = new URLSearchParams(search);
  if (params.getAll('buyResidency').join(',') !== '1') return null;
  if (params.has('phCheckoutReturn') || params.has('phResidencyLifecycleReturn')) return null;
  if (pathname === '/sub_hab' || pathname === '/sub_hab/') return null;
  const carried = new URLSearchParams();
  for (const [key, value] of params) if (key.startsWith('utm_')) carried.append(key, value);
  const query = carried.toString();
  return '/sub_hab' + (query ? '?' + query : '');
}

/** Purchase and QR/pass issuance have separate entry points. No arbitrary product IDs. */
export function isResidencyPurchaseRoute(search: string): boolean {
  const params = new URLSearchParams(search);
  const buy = params.getAll('buyResidency');
  const returned = params.getAll('phCheckoutReturn');
  return (buy.length === 1 && buy[0] === '1' && returned.length === 0)
    || (returned.length === 1 && returned[0] === RESIDENCY_OFFER_KEY && buy.length === 0);
}
