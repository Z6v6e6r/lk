import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AuthForm } from '../auth/AuthForm';
import { useAuth } from '../../context/AuthContext';
import { readAuthToken } from '../../utils/authTokenStorage';
import { previewSubscriptionPromoCode, type SubscriptionPromoQuote } from '../../utils/subscriptionPromoCode';
import { ORBIT_PRODUCT_ID, RA_BOOST_PRODUCT_ID } from '../../consts/subscriptionProductIds';
import { ORBIT_OFFER_KEY } from './orbitOffer';
import { resolvePaymentPhone, resolveStorefrontPromoTarget, validateStorefrontDirectPurchase, type StorefrontBillingOptionId } from './payment';
import { createSubscriptionPromoPayment } from './promoCodePayment';
import { createCabinetRaBoostPayment, createZeroPayment, loadCabinetRaBoostQuote, loadZeroOfferQuote, resolveZeroOffer, withZeroDeadline, RA_BOOST_CREATE_DEADLINE_MS, type ZeroOfferQuote } from './zeroCheckoutPayment';
import { checkoutSessionToken, checkoutTransportMatches, resolveCheckoutPhone } from './zeroCheckoutSession';
import './promo-code.css';
import './storefront-auth-overlay.css';
import './storefront-auth.css';

function money(amount: number): string {
  return new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2 }).format(amount / 100);
}

type PromoCodeDialogProps = { title: string; onClose: () => void } & (
  | { mode: 'orbit-preview' }
  | { mode: 'cabinet-ra-boost' }
  | { mode?: never; subHabOffer?: string; productId: string; planId: string; billingOptionId: StorefrontBillingOptionId }
);

export function SubscriptionPromoCodeDialog(props: PromoCodeDialogProps) {
  const { title, onClose } = props;
  const cabinetRaBoost = props.mode === 'cabinet-ra-boost';
  const productId = props.mode === 'orbit-preview' ? ORBIT_PRODUCT_ID
    : cabinetRaBoost ? RA_BOOST_PRODUCT_ID : props.productId;
  const subHabOffer = props.mode === undefined ? props.subHabOffer : undefined;
  const checkoutAuth = props.mode !== undefined || Boolean(subHabOffer);
  const annual = props.mode === undefined && props.billingOptionId === 'annual';
  const auth = useAuth();
  // communities.js mounts its own React root. Bind its dialog to the checkout
  // session at open. The server profile is still required for preview and pay.
  const [cabinetActor] = useState(() => cabinetRaBoost ? checkoutSessionToken() : null);
  const id = useId();
  const panel = useRef<HTMLElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const busy = useRef(false);
  const paying = useRef(false);
  const [annualTermsAccepted, setAnnualTermsAccepted] = useState(false);
  const [draft, setDraft] = useState('');
  const [quote, setQuote] = useState<{ price: SubscriptionPromoQuote; phone: string; actor: string; offerQuote?: ZeroOfferQuote } | null>(null);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settled, setSettled] = useState(false);
  const activeToken = checkoutAuth ? checkoutSessionToken : readAuthToken;
  const actor = activeToken();
  const authenticated = !auth.isRestoringSession && !auth.isLoading && !auth.needsPhoneVerification
    && (cabinetRaBoost ? actor === cabinetActor && checkoutTransportMatches(actor) : auth.isAuthenticated);
  const currentQuote = authenticated && quote?.actor === actor ? quote : null;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.querySelector<HTMLElement>('button')?.focus();
    const bodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      generation.current += 1;
      document.body.style.overflow = bodyOverflow;
      previous?.focus();
    };
  }, []);

  const close = useCallback(() => {
    if (paying.current) return;
    generation.current += 1;
    onClose();
  }, [onClose]);

  useEffect(() => {
    function handleEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      if (cabinetRaBoost) event.stopImmediatePropagation();
      close();
    }
    document.addEventListener('keydown', handleEscape, cabinetRaBoost);
    return () => document.removeEventListener('keydown', handleEscape, cabinetRaBoost);
  }, [close, cabinetRaBoost]);

  useEffect(() => {
    if (!processing && document.activeElement === document.body) field.current?.focus();
  }, [processing]);

  async function apply() {
    if (busy.current || !authenticated) return;
    if (!draft.trim()) { setError('Введите промокод.'); return; }
    const requestActor = activeToken();
    if (!requestActor || (cabinetRaBoost && (requestActor !== cabinetActor || !checkoutTransportMatches(requestActor)))) {
      setError('Аккаунт изменился. Откройте промокод заново.');
      return;
    }
    const requestGeneration = ++generation.current;
    let active = true;
    const isCurrent = () => active && generation.current === requestGeneration && activeToken() === requestActor;
    busy.current = true; setProcessing(true); setQuote(null); setError(null);
    try {
      const result = await withZeroDeadline((async () => {
        const phone = checkoutAuth
          ? await resolveCheckoutPhone(requestActor, true)
          : await resolvePaymentPhone();
        let offerQuote: ZeroOfferQuote | undefined;
        let friendship = subHabOffer === 'friendship';
        if (cabinetRaBoost) {
          offerQuote = await loadCabinetRaBoostQuote();
        } else if (props.mode === 'orbit-preview' || subHabOffer) {
          offerQuote = await loadZeroOfferQuote(subHabOffer ?? ORBIT_OFFER_KEY);
          if (subHabOffer) {
            const offer = resolveZeroOffer(subHabOffer);
            const exactProduct = offer && (offer.liveProductId
              ?? resolveStorefrontPromoTarget(offer.planId, offer.billingOptionId)?.directProductId);
            if (exactProduct !== productId) throw new Error('Предложение изменилось.');
          }
        } else if (props.mode === undefined) {
          const target = resolveStorefrontPromoTarget(props.planId, props.billingOptionId);
          if (!target || target.directProductId !== productId) throw new Error('Предложение изменилось.');
          await validateStorefrontDirectPurchase(target);
          friendship = target.counterKey === 'friendship';
        }
        if (!isCurrent()) return null;
        if (checkoutAuth && !checkoutTransportMatches(requestActor)) {
          throw new Error('Аккаунт изменился. Войдите заново.');
        }
        const price = await previewSubscriptionPromoCode(productId, phone, draft);
        if (offerQuote && price.sumMinor !== offerQuote.priceMinor) {
          throw new Error('Цена подписки изменилась. Откройте витрину заново и проверьте промокод.');
        }
        if (friendship && price.toPayMinor <= 0) {
          throw new Error('Этот промокод нельзя использовать для выбранного варианта подписки.');
        }
        return { phone, price, offerQuote };
      })(), 12_000);
      if (result && isCurrent()) setQuote({ ...result, actor: requestActor });
    } catch (failure) {
      if (isCurrent()) setError(failure instanceof Error ? failure.message : 'Не удалось применить промокод.');
    } finally {
      active = false;
      busy.current = false;
      if (generation.current === requestGeneration) setProcessing(false);
    }
  }

  async function pay() {
    if (props.mode === 'orbit-preview' || busy.current || !currentQuote || (annual && !annualTermsAccepted)) return;
    const selected = currentQuote;
    const requestGeneration = generation.current;
    let operationActive = true;
    busy.current = true; paying.current = true; setProcessing(true); setError(null);
    try {
      const result = await withZeroDeadline((async () => {
        const phone = checkoutAuth ? await resolveCheckoutPhone(selected.actor, true) : await resolvePaymentPhone();
        if (phone !== selected.phone) throw new Error('Профиль изменился. Примените промокод снова.');
        const canProceed = () => operationActive && generation.current === requestGeneration && activeToken() === selected.actor
          && (!checkoutAuth || checkoutTransportMatches(selected.actor));
        if (props.mode === 'cabinet-ra-boost') {
          if (!selected.offerQuote) throw new Error('Подтвердите стоимость РАбусты заново.');
          return createCabinetRaBoostPayment(phone, selected.offerQuote, canProceed, selected.price);
        }
        if (subHabOffer) return createZeroPayment(subHabOffer, phone, selected.price.toPayMinor, canProceed, selected.offerQuote, selected.price);
        const target = resolveStorefrontPromoTarget(props.planId, props.billingOptionId);
        if (!target || target.directProductId !== productId) throw new Error('Предложение изменилось.');
        await validateStorefrontDirectPurchase(target);
        return createSubscriptionPromoPayment(selected.price, phone,
          canProceed, target.counterKey === 'friendship' ? 'friendship' : undefined);
      })(), cabinetRaBoost || subHabOffer === 'ra-boost' ? RA_BOOST_CREATE_DEADLINE_MS : undefined);
      if (generation.current !== requestGeneration || activeToken() !== selected.actor
        || (checkoutAuth && !checkoutTransportMatches(selected.actor))) return;
      if (result.status === 'redirect') { window.location.href = result.paymentUrl; return; }
      if (result.status === 'pending') throw new Error(result.message);
      setSettled(true); setQuote(null);
    } catch (failure) {
      setQuote(null);
      setError(failure instanceof Error ? failure.message : 'Не удалось подтвердить оплату. Проверьте личный кабинет.');
    } finally { operationActive = false; busy.current = false; paying.current = false; setProcessing(false); }
  }

  return createPortal(<div data-cabinet-promo={cabinetRaBoost || undefined} className="subscription-storefront-runtime subscription-auth-overlay subscription-code-overlay" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`}
    onKeyDown={event => {
      if (event.key !== 'Tab') return;
      const controls = Array.from(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), a[href], [tabindex="0"]') ?? []);
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }}>
    <button type="button" className="subscription-auth-backdrop" aria-label="Закрыть промокод" onClick={close} disabled={paying.current} tabIndex={-1} />
    <section ref={panel} className="subscription-auth-block">
      <button type="button" className="subscription-auth-close" aria-label="Закрыть промокод" onClick={close} disabled={paying.current}>×</button>
      <h2 id={`${id}-title`} className="subscription-auth-title">Промокод</h2>
      <p className="subscription-auth-caption">{title}</p>
      {auth.isRestoringSession ? <p role="status">Проверяем вход…</p> : !authenticated && cabinetRaBoost
        ? <p role="alert">Войдите в личный кабинет и откройте промокод заново.</p>
        : !authenticated ? <><p>Войдите, чтобы проверить промокод.</p><AuthForm onLogin={() => {}} /></>
        : settled ? <p role="status">Оплата подтверждена. Проверьте абонемент в личном кабинете.</p>
          : <>
            <form onSubmit={event => { event.preventDefault(); void apply(); }}>
              <label htmlFor={`${id}-code`}>Промокод</label>
              <div className="subscription-code-controls">
                <input ref={field} id={`${id}-code`} value={draft} placeholder="Введите промокод" autoComplete="off" disabled={processing}
                  aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : undefined}
                  onChange={event => { generation.current += 1; setDraft(event.target.value); setQuote(null); setError(null); }} />
                <button type="submit" className="auth-btn" disabled={processing || !draft.trim()}>{processing ? 'Проверяем…' : 'Применить'}</button>
              </div>
            </form>
            {currentQuote && <div className="subscription-code-price" role="status">
              <p>{props.mode === 'orbit-preview' ? 'Скидка по промокоду' : 'Промокод применён. Скидка'} {money(currentQuote.price.discountMinor)}.</p>
              <p><s>{money(currentQuote.price.sumMinor)}</s> <strong>{props.mode === 'orbit-preview' ? 'Цена со скидкой' : 'К оплате'} {money(currentQuote.price.toPayMinor)}</strong></p>
              {annual && <label className="subscription-consent">
                <input type="checkbox" checked={annualTermsAccepted} disabled={processing} onChange={event => setAnnualTermsAccepted(event.target.checked)} />
                <span>Я ознакомился(ась) и согласен(на) с условиями годовой подписки</span>
              </label>}
              {props.mode !== 'orbit-preview' && <button type="button" className="auth-btn" disabled={processing || (annual && !annualTermsAccepted)} onClick={() => { void pay(); }}>
                {processing ? 'Создаём оплату…' : `Оформить за ${money(currentQuote.price.toPayMinor)}`}
              </button>}
            </div>}
          </>}
      {error && <p id={`${id}-error`} className="auth-error" role="alert">{error}</p>}
    </section>
  </div>, document.body);
}
