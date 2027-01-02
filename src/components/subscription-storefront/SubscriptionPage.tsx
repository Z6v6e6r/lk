import { useInvoiceStatus } from './useInvoiceStatus';
import { hasZeroAttempt, parseZeroLiveProductQuote, resolveZeroOffer, type ZeroOfferQuote } from './zeroCheckoutPayment';
import { openCheckoutStatus, startCheckout } from './zeroCheckoutMount';
import { fastOfferKey } from './zeroCheckoutOffers';
import { usePendingCheckoutReconciliation } from './usePendingCheckoutReconciliation';
import { SubscriptionPromoCodeDialog } from './SubscriptionPromoCodeDialog';
import { useEffect, useRef, useState } from 'react';
import { apiFetchTournamentSubscriptionStatus, apiGetSubscriptionProduct } from '../../utils/apiClient';
import { CABINET_URL } from '../../consts/api_config';
import { RA_BOOST_PRODUCT_ID } from '../../consts/subscriptionProductIds';
import { RESIDENCY_PRODUCT_ID } from '../../residency/residencyPurchase';
import { SubscriptionStorefront } from './SubscriptionStorefront';
import { OrbitStationOffer } from './OrbitCard';
import { summerPlanPresentation, friendshipVariantBenefits, atlantyPlanPresentation } from './presentation';
import {
  billingFromStatus, canContinue, energy5BillingOptions, eventStorefrontPlans, storefrontPlanKeysForSearch,
  friendshipBillingOptions, holdMonthlyFriendship, isSubHabCatalogue, readSubHabProductPrice,
  scopedStorefrontStatuses, subHabAdditionalPlans, subHabCataloguePlans,
  ATLANTY_PLAN_ID, ATLANTY_VARIANT, FRIENDSHIP_TWO_HOURS_PRODUCT_ID, atlantyBillingOptions, normalizeStorefrontVariant,
  parseFriendshipTwoHoursProduct, type StorefrontStatus, type SubHabPrices,
} from './catalog';
import type { SubscriptionPlanSelection, SubscriptionStorefrontView } from './model';
import { loadTournamentSubscriptionStatuses } from '../../utils/tournamentSubscriptionStatusLoader';
import {
  StorefrontPaymentError,
  clearStorefrontPaymentRef,
  confirmStorefrontPayment,
  readPendingPaymentEntries,
  readStorefrontPaymentRef,
  resolveStorefrontPromoTarget,
  type PendingPaymentEntry,
  type StorefrontBillingOptionId,
} from './payment';
import markUrl from './assets/brand/подписка.svg';

const PAYMENT_CONFIRM_ATTEMPTS = 3;
const PAYMENT_CONFIRM_RETRY_MS = 4000;

function readSubHabCheckoutQuote(product: unknown, offer: 'residency' | 'ra-boost' | 'friendship-two-hours'): ZeroOfferQuote | null {
  try { return parseZeroLiveProductQuote(product, offer, 'sub_hab'); }
  catch { return null; }
}

export function SubscriptionPage({ onBack, cabinetUrl, previewView, variant }: {
  onBack?: () => void;
  cabinetUrl?: string | null;
  previewView?: SubscriptionStorefrontView;
  /** Variant requested by the hosting Tilda block; URL `variant` is the fallback. */
  variant?: string | null;
}) {
  const search = typeof window === 'undefined' ? '' : window.location.search;
  const searchVariant = new URLSearchParams(search).get('variant');
  // An empty host value (a Tilda block whose data prop is blank) must not shadow
  // the documented `?variant=` fallback.
  const isAtlantyVariant = (normalizeStorefrontVariant(variant) ?? normalizeStorefrontVariant(searchVariant)) === ATLANTY_VARIANT;
  const showSubHabOffers = !previewView && !isAtlantyVariant && typeof window !== 'undefined'
    && isSubHabCatalogue(window.location.pathname, search);
  const [statuses, setStatuses] = useState<readonly StorefrontStatus[] | null>(null);
  /** Verified sale price of the two-hour product. */
  const [twoHourProductPriceMinor, setTwoHourProductPriceMinor] = useState<number | null>(null);
  const [subHabPrices, setSubHabPrices] = useState<SubHabPrices & { quotes?: Record<string, ZeroOfferQuote | null> }>({
    residency: null, residencyCheckout: null, raBoost: null, raBoostCheckout: null,
  });
  const [error, setError] = useState(false);
  const [promoSelection, setPromoSelection] = useState<{ previewOnly?: boolean; subHabOffer?: string; productId: string; title: string; planId: string; billingOptionId: StorefrontBillingOptionId } | null>(null);
  const [notice, setNotice] = useState<string | null>(() => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('subscriptionPromoReturn') === '1'
    ? 'Покупка отправлена в Viva. Проверьте абонементы в личном кабинете; если результат неясен, обратитесь в поддержку.' : null);
  const [failure, setFailure] = useState<string | null>(null);
  const confirmationStartedRef = useRef(false);

  useEffect(() => {
    // The club page sells direct products, so it has no counter to poll.
    if (previewView || isAtlantyVariant) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController | null = null;
    async function refresh() {
      controller = new AbortController();
      const deadline = setTimeout(() => controller?.abort(), 12_000);
      try {
        const signal = controller.signal;
        // The independent Viva product reads can succeed even if the shared inventory fails.
        const [inventory, twoHourProduct, twoHourStatus, residencyResult, raBoostResult] = await Promise.all([loadTournamentSubscriptionStatuses(
          [{ counterKey: 'network_friendship' }],
          async params => {
            const response = await apiFetchTournamentSubscriptionStatus(params ?? {}, { signal });
            return { ...response, data: response.data ? scopedStorefrontStatuses(response.data, params?.counterKey) : null };
          },
        ).catch(() => null), apiGetSubscriptionProduct(FRIENDSHIP_TWO_HOURS_PRODUCT_ID, { signal }).catch(() => null),
        apiFetchTournamentSubscriptionStatus({ counterKey: 'friendship_two_hours' }, { signal }).catch(() => null),
        showSubHabOffers ? apiGetSubscriptionProduct(RESIDENCY_PRODUCT_ID, { signal, fresh: true }).catch(() => null) : null,
        showSubHabOffers ? apiGetSubscriptionProduct(RA_BOOST_PRODUCT_ID, { signal, fresh: true }).catch(() => null) : null]);
        if (cancelled) return;
        const residencyProduct = !residencyResult?.error ? residencyResult?.data : null;
        const raBoostProduct = !raBoostResult?.error ? raBoostResult?.data : null;
        const quotes = {
          residency: readSubHabCheckoutQuote(residencyProduct, 'residency'),
          'ra-boost': readSubHabCheckoutQuote(raBoostProduct, 'ra-boost'),
          'friendship-two-hours': showSubHabOffers && !twoHourProduct?.error
            ? readSubHabCheckoutQuote(twoHourProduct?.data, 'friendship-two-hours') : null,
        };
        setSubHabPrices({
          quotes,
          residency: readSubHabProductPrice(residencyProduct, RESIDENCY_PRODUCT_ID, 30),
          residencyCheckout: quotes.residency?.priceMinor ?? null,
          raBoost: readSubHabProductPrice(raBoostProduct, RA_BOOST_PRODUCT_ID, 7),
          raBoostCheckout: quotes['ra-boost']?.priceMinor ?? null,
        });
        setTwoHourProductPriceMinor(twoHourProduct && !twoHourProduct.error
          ? parseFriendshipTwoHoursProduct(twoHourProduct.data, showSubHabOffers ? 'sub_hab' : undefined) : null);
        if (!inventory || inventory.aggregateResult.error || !inventory.aggregateResult.data) throw new Error('Status unavailable');
        setStatuses([
          ...inventory.statuses.filter(status => !inventory.failedExplicitCounterKeys.includes(status.counterKey ?? '')),
          ...(!twoHourStatus?.error && Array.isArray(twoHourStatus?.data)
            ? scopedStorefrontStatuses(twoHourStatus.data, 'friendship_two_hours') : []),
        ]);
        setError(false);
      } catch {
        if (!cancelled) { setTwoHourProductPriceMinor(null); setError(true); }
      } finally {
        clearTimeout(deadline);
        // A request completes before another is scheduled: responses cannot race.
        if (!cancelled) timer = setTimeout(() => { void refresh(); }, 30_000);
      }
    }
    void refresh();
    return () => { cancelled = true; clearTimeout(timer); controller?.abort(); };
  }, [previewView, isAtlantyVariant, showSubHabOffers]);

  /**
   * Confirms a payment created by this widget once the bank returns the visitor
   * to this page: the bank redirect carries the payment reference in the URL.
   * Only a confirmed payment sends the visitor to the cabinet.
   */
  useEffect(() => {
    if (previewView || confirmationStartedRef.current) return;
    if (showSubHabOffers) { clearStorefrontPaymentRef(); return; }
    const urlPaymentRef = readStorefrontPaymentRef(window.location.search);
    if (!urlPaymentRef) return;
    confirmationStartedRef.current = true;

    const stored = readPendingPaymentEntries().find(entry => entry.paymentRef === urlPaymentRef);
    const entry: PendingPaymentEntry = stored ?? {
      paymentRef: urlPaymentRef,
      counterKey: null,
      planId: null,
      campaignKey: null,
      createdAt: new Date().toISOString(),
    };

    let cancelled = false;
    void (async () => {
      for (let attemptIndex = 0; attemptIndex < PAYMENT_CONFIRM_ATTEMPTS; attemptIndex += 1) {
        const result = await confirmStorefrontPayment(entry);
        if (cancelled) return;
        setNotice(result.message);
        if (result.status !== 'pending') {
          clearStorefrontPaymentRef();
          const target = (cabinetUrl || CABINET_URL || '').trim();
          if (result.status === 'paid' && target && typeof window !== 'undefined') {
            window.setTimeout(() => { window.location.href = target; }, 1200);
          }
          return;
        }
        await new Promise(resolve => setTimeout(resolve, PAYMENT_CONFIRM_RETRY_MS));
        if (cancelled) return;
      }
      if (!cancelled) {
        setNotice('Платёж ещё обрабатывается банком. Статус обновится автоматически.');
        clearStorefrontPaymentRef();
      }
    })();

    return () => { cancelled = true; };
  }, [cabinetUrl, previewView, showSubHabOffers]);

  useEffect(() => {
    const onCheckoutNotice = (event: Event) => {
      const message = (event as CustomEvent<unknown>).detail;
      if (typeof message === 'string') setNotice(message);
    };
    window.addEventListener('padlhub:checkout-notice', onCheckoutNotice);
    return () => window.removeEventListener('padlhub:checkout-notice', onCheckoutNotice);
  }, []);

  function handleChoose(selection: SubscriptionPlanSelection, gesture?: Event) {
    if (previewView || !gesture) return;
    const key = fastOfferKey(selection.planId, selection.billingOptionId);
    const option = plans.find(p => p.id === selection.planId)?.billingOptions.find(b => b.id === selection.billingOptionId);
    try {
      if (!key || !option || option.ctaDisabled || !option.canResume && option.priceMinor === null) throw new StorefrontPaymentError('Этот вариант подписки пока недоступен для оплаты');
      if (showSubHabOffers && option.canResume) {
        if (!gesture.isTrusted) return;
        const invoice = invoices[key];
        if (invoice?.status === 'paid') {
          window.location.assign(CABINET_URL || '/lk_new');
        } else {
          const resume = invoice?.status === 'active' ? { gesture, invoice } : undefined;
          const reviewOnly = invoice && 'reviewOnly' in invoice && invoice.reviewOnly;
          if (!openCheckoutStatus(key, resume, reviewOnly)) setNotice('Обновите статус подписки в личном кабинете.');
        }
        return;
      }
      startCheckout(key, option.priceMinor ?? 0, gesture, option.canResume, showSubHabOffers ? subHabPrices.quotes?.[key] : null);
    } catch (failure) { setFailure(failure instanceof Error ? failure.message : 'Не удалось открыть оформление.'); }
  }

  const monthlyHeld = typeof window !== 'undefined' && holdMonthlyFriendship(window.location.pathname);
  const planKeys = storefrontPlanKeysForSearch(search);
  const counterPlans = isAtlantyVariant
    ? [{
      ...atlantyPlanPresentation,
      id: ATLANTY_PLAN_ID,
      billingOptions: atlantyBillingOptions(),
      ctaLabel: 'Оплатить',
      ctaDisabled: false,
    }]
    : planKeys.flatMap(key => {
      const status = statuses?.find(item => item.counterKey === key);
      if (!status && !showSubHabOffers && key !== 'friendship' && !hasZeroAttempt(key)) return [];
      const monthly = status ? billingFromStatus(status) : [];
      const showMonthlyPlaceholder = !status || (showSubHabOffers && key === 'ra' && !monthly.length);
      const billingOptions = key === 'friendship'
        ? friendshipBillingOptions(statuses ?? [], error, twoHourProductPriceMinor)
          .filter(option => option.id !== 'annual')
          .map(option => ({
            ...option,
            ...(showSubHabOffers ? { label: option.id === 'monthly-two-hours' ? '2 часа' : '1 час' } : {}),
            ...(monthlyHeld && option.id === 'monthly' ? {
              ctaDisabled: true, ctaLabel: 'Сейчас недоступно', progress: undefined,
              statusMessage: 'Новые покупки временно недоступны',
            } : {}),
            benefitGroups: friendshipVariantBenefits[option.id],
          }))
        : key === 'energy5'
          ? (status ? energy5BillingOptions(status) : [{ id: 'monthly', label: '60 дней, 5 занятий', priceMinor: null }])
          : showMonthlyPlaceholder ? [{
            id: 'monthly', label: resolveZeroOffer(key)?.period ?? '30 дней', priceMinor: null,
            ...(showSubHabOffers ? { priceSuffix: '/ 30 дней' } : {}),
          }] : monthly;
      if (!billingOptions.length) return [];
      return [{
        ...summerPlanPresentation[key], id: key, billingOptions,
        ...(key === 'friendship' && monthlyHeld && !hasZeroAttempt(key)
          ? { initialBillingOptionId: 'monthly-two-hours' } : {}),
        ctaLabel: key === 'ra' ? 'Оформить подписку' : 'Оплатить',
        ctaDisabled: (key === 'friendship' ? error : !status || !canContinue(status, error)),
      }];
    });
  const [residencyPlan, boostPlan] = subHabAdditionalPlans(subHabPrices, summerPlanPresentation.ra.benefitGroups);
  const eventPlans = showSubHabOffers ? eventStorefrontPlans(search, boostPlan, counterPlans) : null;
  const basePlans = eventPlans ?? (showSubHabOffers
    ? subHabCataloguePlans(residencyPlan, boostPlan, counterPlans)
    : counterPlans);
  const invoices = useInvoiceStatus(showSubHabOffers && !promoSelection);
  const checkingPayments = usePendingCheckoutReconciliation(basePlans.flatMap(plan =>
    plan.billingOptions.flatMap(option => {
      const key = fastOfferKey(plan.id, option.id);
      return key ? [key] : [];
    })), !previewView && !isAtlantyVariant && !showSubHabOffers);
  const plans = basePlans.map(plan => {
    const pending = plan.billingOptions.some(option => {
      const key = fastOfferKey(plan.id, option.id);
      return key && (hasZeroAttempt(key) || invoices[key]);
    });
    if (!pending) return plan;
    return { ...plan, ctaDisabled: false, billingOptions: plan.billingOptions.map(option => {
      const key = fastOfferKey(plan.id, option.id);
      const canResume = Boolean(key && (hasZeroAttempt(key) || invoices[key]));
      const checking = Boolean(key && checkingPayments.includes(key));
      if (!canResume || !key) return { ...option, canResume: false, ctaDisabled: plan.ctaDisabled || option.ctaDisabled };
      if (showSubHabOffers) {
        const invoice = invoices[key];
        const checkingNow = invoice?.status === 'checking';
        const ctaLabel = checkingNow ? 'Проверяем оплату…'
          : invoice?.status === 'paid' ? 'Перейти в личный кабинет'
          : invoice?.status === 'active' ? 'Продолжить оплату' : 'Проверить оплату ещё раз';
        return { ...option, canResume, ctaDisabled: checkingNow, ctaLabel,
          priceMinor: invoice?.status === 'active' ? invoice.amountMinor : option.priceMinor,
          statusMessage: invoice?.status === 'active' ? undefined : invoice?.message || undefined };
      }
      return { ...option, canResume, ctaDisabled: checking, statusMessage: undefined,
        ctaLabel: checking ? 'Проверяем оплату…' : showSubHabOffers ? 'Проверить оплату' : 'Продолжить оплату' };
    }) };
  });
  const view = previewView ?? (isAtlantyVariant
    ? {
      id: 'lk1-subscription-atlanty', title: 'ДРУЖБА.АТЛАНТЫ',
      description: 'Подписка клуба «Атланты»', markUrl, markAlt: 'Подписка',
      sections: [{ id: 'subscription-atlanty', plans }],
    }
    : {
      id: 'lk1-subscriptions', title: eventPlans ? 'Выбор подписки' : 'Играй в падел выгодно',
      description: eventPlans ? 'Сравните сроки и условия' : 'Выберите подписку под свой ритм игры',
      markUrl: eventPlans ? undefined : markUrl, markAlt: 'Подписка',
      layout: showSubHabOffers ? 'sub-hab' : undefined,
      sections: [{ id: 'subscriptions-monthly', title: showSubHabOffers ? 'Подписки на всю сеть' : undefined, plans }],
    });

  /**
   * A failed status refresh stays silent: the cards keep the last known data and
   * the 30-second loop retries on its own. Only first load and the genuinely
   * empty catalogue talk to the visitor. The club page needs no status at all.
   */
  const statusNotice = isAtlantyVariant ? null
    : error ? null
      : !statuses && !plans.some(plan => plan.billingOptions.some(option => option.canResume)) ? 'Загружаем подписки…'
        : !plans.length ? 'Сейчас нет доступных предложений.' : null;

  return <>
    {promoSelection && <SubscriptionPromoCodeDialog key={promoSelection.subHabOffer ?? promoSelection.productId} {...promoSelection} onClose={() => setPromoSelection(null)} />}
    {!previewView && statusNotice && <div className="subscription-storefront" style={{ minHeight: 0 }}>
      <div className="subscription-status-message" role="status">
        {!statuses ? <div className="subscription-loading" aria-label={statusNotice}>
          <span className="subscription-loading-ball" aria-hidden="true" />
          <span className="subscription-loading-ball" aria-hidden="true" />
          <span className="subscription-loading-ball" aria-hidden="true" />
          <span className="subscription-loading-label">{statusNotice}</span>
        </div> : statusNotice}
      </div>
    </div>}
    {(previewView || statuses || isAtlantyVariant || (showSubHabOffers && error) || plans.some(plan => plan.billingOptions.some(option => option.canResume))) && <>
      {notice && <p className="subscription-status-message" role="status">{notice}</p>}
      {failure && <p className="subscription-status-message subscription-status-message--error" role="alert">{failure}</p>}
      <SubscriptionStorefront view={view} onBack={onBack} onChoose={handleChoose}
        stationOffer={showSubHabOffers && !eventPlans ? <OrbitStationOffer /> : null}
        renderCheckoutAddon={previewView ? undefined : (selection, disabled) => {
          const billingOptionId = selection.billingOptionId as StorefrontBillingOptionId;
          const offerKey = fastOfferKey(selection.planId, billingOptionId);
          const offer = showSubHabOffers && offerKey ? resolveZeroOffer(offerKey) : null;
          const target = resolveStorefrontPromoTarget(selection.planId, billingOptionId);
          const productId = offer?.liveProductId ?? target?.directProductId;
          const plan = plans.find(item => item.id === selection.planId);
          const option = plan?.billingOptions.find(item => item.id === billingOptionId);
          const previewOnly = offer?.key === 'ra' && option?.canResume === true;
          const statusButton = offer && option?.canResume && invoices[offer.key]?.status === 'active'
            ? <button type="button" className="subscription-card__promo-trigger" aria-haspopup="dialog"
                disabled={disabled} onClick={() => {
                  try { openCheckoutStatus(offer.key); }
                  catch { setFailure('Не удалось открыть сохранённый счёт. Обновите страницу.'); }
                }}>Проверить статус счёта</button> : null;
          if (!productId || (statusButton && !previewOnly)) return statusButton;
          return <>{statusButton}<button type="button" className="subscription-card__promo-trigger" aria-haspopup="dialog"
            disabled={!previewOnly && (disabled || option?.canResume)}
            onClick={() => setPromoSelection({ previewOnly, planId: selection.planId, billingOptionId, productId,
              subHabOffer: offer?.key, title: `${offer?.label ?? plan?.label ?? ''} · ${option?.label ?? ''}` })}>
            У меня есть промокод
          </button></>;
        }} />
    </>}
  </>;
}
