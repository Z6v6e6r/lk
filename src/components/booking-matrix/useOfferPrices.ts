import { useEffect, useState } from 'react';
import { apiFetchTournamentSubscriptionStatus, apiGetSubscriptionProduct } from '../../utils/apiClient';
import { RESIDENCY_PRODUCT_ID } from '../../residency/residencyPurchase';
import { FRIENDSHIP_MONTHLY_PRODUCT_ID, FRIENDSHIP_TWO_HOURS_PRODUCT_ID,
  readSubHabProductPrice, scopedStorefrontStatuses } from '../subscription-storefront/catalog';
import { twoHourOfferPrice, type FriendsDirection } from './subscriptionOffers';
import type { ServiceKind } from './paymentMatrix';
import type { PurchaseChoice } from './purchaseChoices';
import { SUBSCRIPTION_PLANS } from './privilegeRules';
import { SUBSCRIPTION_CATEGORY_LIMIT_PRODUCT_IDS } from '../../utils/subscriptionCategoryDailyLimit';
import { positiveMinor } from './nativeQuote';

type Prices = { residencyPrice: number | null; purchaseChoices: PurchaseChoice[] };
const empty: Prices = { residencyPrice: null, purchaseChoices: [] };

// B3 catalogue reads are informational. No price from this inventory is a
// participant quote or permission to open a subscription checkout.
async function readPrices(service: ServiceKind, signal: AbortSignal, direction?: FriendsDirection): Promise<Prices> {
  const game = service === 'game';
  const includeTwoHour = game || (service === 'tournament' && !!direction);
  const [inventory, residency, twoHour, twoHourStatus] = await Promise.all([
    apiFetchTournamentSubscriptionStatus({}, { signal }).catch(() => null),
    apiGetSubscriptionProduct(RESIDENCY_PRODUCT_ID, { signal, fresh: true }).catch(() => null),
    includeTwoHour ? apiGetSubscriptionProduct(FRIENDSHIP_TWO_HOURS_PRODUCT_ID, { signal }).catch(() => null) : null,
    includeTwoHour ? apiFetchTournamentSubscriptionStatus({ counterKey: 'friendship_two_hours' }, { signal }).catch(() => null) : null,
  ]);
  const resident = residency && !residency.error ? readSubHabProductPrice(residency.data, RESIDENCY_PRODUCT_ID, 30) : null;
  const statuses = [
    ...(inventory && !inventory.error && Array.isArray(inventory.data) ? scopedStorefrontStatuses(inventory.data) : []),
    ...(twoHourStatus && !twoHourStatus.error && Array.isArray(twoHourStatus.data)
      ? scopedStorefrontStatuses(twoHourStatus.data, 'friendship_two_hours') : []),
  ];
  const purchaseChoices: PurchaseChoice[] = [];
  for (const { id, name } of SUBSCRIPTION_PLANS) {
    if (!game && id !== 'ra' && !(id === 'friendship-2' && includeTwoHour)) continue;
    const matches = statuses.filter(row => row.counterKey === (id === 'friendship-2' ? 'friendship_two_hours' : id));
    const [status] = matches;
    if (matches.length !== 1 || !positiveMinor(status.priceMinor) || !status.productId || !status.bindingReady) continue;
    if (id === 'ra' && status.productId !== SUBSCRIPTION_CATEGORY_LIMIT_PRODUCT_IDS.ra) continue;
    if (id === 'friendship' && status.productId !== FRIENDSHIP_MONTHLY_PRODUCT_ID) continue;
    if (id === 'friendship-2' && (status.productId !== FRIENDSHIP_TWO_HOURS_PRODUCT_ID
      || !twoHour || twoHour.error || twoHourOfferPrice(twoHour.data, direction) !== status.priceMinor)) continue;
    const price = status.priceMinor / 100;
    purchaseChoices.push({ id, name, days: 30, price,
      subscription: { id, name, plan: id, services: [service], price, available: false },
      option: { kind: 'subscription', mode: 'offer', amount: null, subscriptionPlan: id } });
  }
  purchaseChoices.sort((a, b) => a.price! - b.price! || (a.id === 'ra' ? -1 : b.id === 'ra' ? 1 : a.id.localeCompare(b.id)));
  return { residencyPrice: resident === null ? null : resident / 100, purchaseChoices };
}

export function useOfferPrices(identity: string | null, service: ServiceKind, direction?: FriendsDirection) {
  const key = identity && JSON.stringify([identity, service, direction]);
  const [result, setResult] = useState<{ key: string; prices: Prices } | null>(null);
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    void readPrices(service, controller.signal, direction).then(prices => {
      if (!controller.signal.aborted) setResult({ key, prices });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ key, prices: empty });
    }).finally(() => clearTimeout(timeout));
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [key, service, direction]);
  return result && result.key === key ? result.prices : empty;
}
