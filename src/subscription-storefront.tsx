import { StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Component, type ReactNode } from 'react';
import { OrbitSubscriptionPage } from './components/subscription-storefront/OrbitSubscriptionPage';
import { isOrbitStorefront } from './components/subscription-storefront/orbitOffer';
import { SubscriptionPage } from './components/subscription-storefront/SubscriptionPage';
import { PromoSubscriptionPage } from './components/subscription-storefront/PromoSubscriptionPage';
import { readStorefrontPromoKey } from './components/subscription-storefront/promo';
import type { SubscriptionStorefrontView } from './components/subscription-storefront/model';
import { AuthProvider } from './context/AuthContext';
import { CABINET_URL, IS_DEV_RELEASE_CHANNEL } from './consts/api_config';
import { installGlobalErrorTracking, trackAnalyticsEvent } from './utils/analytics';
import './components/subscription-storefront/storefront-idle-guard.css';
import { isFastOffer } from './components/subscription-storefront/zeroCheckoutOffers';
import { openCheckout, closeCheckout, resumeCheckout, isCheckoutOpen, startCheckout } from './components/subscription-storefront/zeroCheckoutMount';
import { canOpenZeroOffer, loadZeroOfferPrice, resolveZeroOffer } from './components/subscription-storefront/zeroCheckoutPayment';

type MountData = { previewView?: SubscriptionStorefrontView; cabinetUrl?: string | null; variant?: string | null };
type MountOptions = { targetId?: string; onClose?: () => void; data?: MountData };

let root: Root | null = null;
let restoreScope: (() => void) | null = null;

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <p role="alert">Не удалось показать подписки. Обновите страницу.</p> : this.props.children; }
}

/** Cabinet target used after a confirmed payment or when the widget is closed. */
function resolveCabinetUrl(data?: MountData): string {
  const explicit = String(data?.cabinetUrl || '').trim();
  if (explicit) return explicit;
  const search = typeof window === 'undefined' ? '' : window.location.search;
  const fromQuery = String(new URLSearchParams(search).get('cabinetUrl') || '').trim();
  return fromQuery || CABINET_URL || '';
}

function unmount(): boolean {
  if (isCheckoutOpen() && !closeCheckout()) return false;
  root?.unmount(); root = null; restoreScope?.(); restoreScope = null; return true;
}

function mount(options: MountOptions = {}) {
  const container = document.getElementById(options.targetId ?? 'padlhub-subscriptions');
  if (!container) throw new Error('Subscription storefront mount target not found');
  const localPreview = ['localhost', '127.0.0.1', ''].includes(window.location.hostname);
  const orbitStorefront = isOrbitStorefront(window.location.pathname);
  const cabinetUrl = resolveCabinetUrl(options.data);
  const offerKey = readStorefrontPromoKey(window.location.search);
  installGlobalErrorTracking();
  trackAnalyticsEvent('widget_bundle_loaded', { entry: 'subscription-storefront' });
  if (!unmount()) throw new Error('Дождитесь результата оплаты перед новым открытием.');
  root = createRoot(container);
  const hadScope = container.classList.contains('subscription-storefront-runtime');
  restoreScope = () => { if (!hadScope) container.classList.remove('subscription-storefront-runtime'); };
  container.classList.add('subscription-storefront-runtime');
  root.render(
    <StrictMode>
      <Boundary>
        {orbitStorefront ? <OrbitSubscriptionPage /> : <AuthProvider>
          {offerKey !== null ? <PromoSubscriptionPage offerKey={offerKey} cabinetUrl={cabinetUrl} onBack={options.onClose} /> : <SubscriptionPage
            cabinetUrl={cabinetUrl}
            onBack={options.onClose}
            variant={options.data?.variant}
            previewView={localPreview ? options.data?.previewView : undefined}
          />}
        </AuthProvider>}
      </Boundary>
    </StrictMode>,
  );
  if (!orbitStorefront && (!localPreview || !options.data?.previewView)) resumeCheckout();
}

declare global { interface Window { LKWidgetSubscriptionStorefront?: {
  mount: typeof mount; unmount: typeof unmount;
  checkoutVersion: 1; checkoutIsolationVersion: 1; checkoutChannel: 'prod' | 'dev'; openCheckout: typeof openCheckout; closeCheckout: typeof closeCheckout; resumeCheckout: typeof resumeCheckout; isCheckoutOpen: typeof isCheckoutOpen;
  supportsCheckoutOffer: (offerKey: string) => boolean;
  loadCheckoutOfferPrice: typeof loadZeroOfferPrice;
  directCheckoutAllOffersVersion: 1; supportsDirectCheckoutOffer: (key: string) => boolean;
  directCheckoutVersion: 1; startCheckout: typeof startCheckout;
  /** Page variants this bundle can render; blocks must fail closed on a missing one. */
  storefrontVariants: readonly string[];
} } }
window.LKWidgetSubscriptionStorefront = {
  mount, unmount, checkoutVersion: 1, checkoutIsolationVersion: 1, checkoutChannel: IS_DEV_RELEASE_CHANNEL ? 'dev' : 'prod',
  openCheckout, closeCheckout, resumeCheckout, isCheckoutOpen, directCheckoutAllOffersVersion: 1, supportsDirectCheckoutOffer: (key: string) => { const o = resolveZeroOffer(key); return isFastOffer(key) && canOpenZeroOffer(key) && !!(o?.target || o?.promo || o?.liveProductId); }, directCheckoutVersion: 1, startCheckout, loadCheckoutOfferPrice: loadZeroOfferPrice, supportsCheckoutOffer: (offerKey: string) => {
    if (!canOpenZeroOffer(offerKey)) return false;
    const offer = resolveZeroOffer(offerKey);
    return Boolean(offer && (offer.promo || offer.target || offer.liveProductId));
  },
  storefrontVariants: ['atlanty', 'orbit'],
};
export { mount, unmount };
