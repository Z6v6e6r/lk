import { notifyResidencyReady } from '../../residency/activationRefresh';
import type { captureInvoiceResume, InvoiceGuard } from './invoiceResume';
import { recoverInvoice } from './checkoutRecovery';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useCheckoutAuthEvent } from './CheckoutAuthProvider';
import { isCheckoutReturn } from './zeroCheckoutOffers';
import { armFastResume, bindFastQuote, cancelFastIntent, claimFastIntent, claimFastResume, readFastIntent } from './zeroCheckoutIntent';
import { checkoutSessionToken, checkoutTransportMatches, resolveCheckoutPhone, verifyFastCheckoutSession, type FastCheckoutSession } from './zeroCheckoutSession';
import { useAuth } from '../../context/AuthContext';
import { AuthForm } from '../auth/AuthForm';
import { CABINET_URL } from '../../consts/api_config';
import { StorefrontPaymentError } from './payment';
import { resolvePromoCabinetUrl } from './promo';
import { PATRIOTS_PLAN_ID, SUB_HAB_RECOVERY_ENABLED, TRK_LETO_OFFER } from './catalog';
import { clearOrbitCheckoutReturn, ORBIT_OFFER_KEY } from './orbitOffer';
import { hasCheckableSubHabAttempt, isCabinetResidency, canCancelSavedSubHabCheckout, clearSubHabCheckoutReturn, ZERO_CHECKOUT_RETURN, confirmZeroPayment, createZeroPayment, resumeZeroPayment, hasZeroAttempt, isSubHabRecoveryOffer, usesStrictDirectCheckout, loadZeroOfferQuote, type ZeroOfferQuote, resolveZeroOffer, withZeroDeadline, RA_BOOST_CREATE_DEADLINE_MS, ZERO_PENDING_MESSAGE } from './zeroCheckoutPayment';
import './zero-checkout.css';

export function ZeroCheckoutDialog({ offerKey, onClose, onBusy, fast, resumeClick, initialReviewOnly = false, resumeExisting = false, statusOnly = false }: {
  offerKey: string; onClose: () => void; onBusy: (busy: boolean) => void;
  initialReviewOnly?: boolean;
  resumeClick?: ReturnType<typeof captureInvoiceResume>;
  fast?: FastCheckoutSession; resumeExisting?: boolean; statusOnly?: boolean;
}) {
  const auth = useAuth();
  const offer = useMemo(() => resolveZeroOffer(offerKey)!, [offerKey]);
  const authEvent = useCheckoutAuthEvent();
  const checkoutIdentity = authEvent.restoredIdentity ?? authEvent.interactiveIdentity;
  const resuming = Boolean(fast?.resume || resumeExisting);
  const leto = offerKey === TRK_LETO_OFFER.key;
  const subHabRecovery = isSubHabRecoveryOffer(offerKey);
  const [fastActive, setFastActive] = useState(Boolean(fast) || resumeExisting);
  const pendingClick = useRef(resumeClick);
  const cardResume = useRef<InvoiceGuard>(undefined);
  const [reviewOnly, setReviewOnly] = useState(initialReviewOnly);
  const fastStarted = useRef(false);
  const checkedBankReturn = useRef(false);
  const [manualCheck, setManualCheck] = useState(false);
  const returnKeys = new URLSearchParams(window.location.search).getAll(ZERO_CHECKOUT_RETURN);
  const subHabBankReturn = (subHabRecovery || leto) && statusOnly && returnKeys.length === 1 && returnKeys[0] === offerKey;
  const [foreground, setForeground] = useState(!document.hidden);
  const patriotsPendingBenefits = offerKey === PATRIOTS_PLAN_ID;
  const [quote, setQuote] = useState<ZeroOfferQuote | null>(null);
  const [price, setPrice] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [processing, setProcessing] = useState(false);
  const [blocked, setBlocked] = useState(() => statusOnly || hasZeroAttempt(offerKey) || isCheckoutReturn());
  const cabinetResidency = isCabinetResidency(offerKey);
  const cabinetReturn = cabinetResidency && returnKeys.length === 1 && returnKeys[0] === offerKey;
  const verifyExistingPayment = cabinetReturn || resuming || statusOnly || blocked;
  const checkingDirectPayment = verifyExistingPayment && (cabinetResidency || usesStrictDirectCheckout(offerKey));
  const reopenSavedPayment = (offerKey === ORBIT_OFFER_KEY || subHabRecovery) && (statusOnly || blocked) || leto && blocked;
  const [terms, setTerms] = useState(false);
  const [revision, setRevision] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const alive = useRef(true);
  const busy = useRef(false);
  const bankRedirect = useRef(false);
  const authenticated = auth.isAuthenticated && !auth.isRestoringSession && !auth.isLoading && !auth.needsPhoneVerification;
  const authReady = useRef(authenticated);
  useEffect(() => { authReady.current = authenticated; }, [authenticated]);
  const dismissCheckout = useCallback((message: string) => {
    window.dispatchEvent(new CustomEvent('padlhub:checkout-notice', { detail: message }));
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (offerKey !== ORBIT_OFFER_KEY && !subHabRecovery) return;
    const restoreFromBank = (event: PageTransitionEvent) => {
      if (event.persisted && bankRedirect.current) {
        dismissCheckout(subHabRecovery ? 'Возвращаемся к вашей подписке.' : ZERO_PENDING_MESSAGE);
      }
    };
    window.addEventListener('pageshow', restoreFromBank);
    return () => window.removeEventListener('pageshow', restoreFromBank);
  }, [offerKey, dismissCheckout, subHabRecovery]);

  useEffect(() => {
    alive.current = true;
    const previous = document.activeElement;
    const element = dialog.current;
    const onStorage = () => { if (hasZeroAttempt(offerKey)) setBlocked(true); };
    const visibility = () => setForeground(!document.hidden);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('storage', onStorage);
    return () => {
      alive.current = false;
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', visibility);
      element?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [offerKey]);

  // Automatic authenticated checkout is headless; only login/terms/manual checkout opens a dialog.
  const showDialog = !authenticated || (!fastActive && !resuming)
    || !blocked && (offer.billingOptionId === 'annual' || patriotsPendingBenefits) && !terms;
  useEffect(() => {
    if (showDialog && !dialog.current?.open) dialog.current?.showModal();
    else if (!showDialog && dialog.current?.open) dialog.current?.close();
  }, [showDialog]);

  useEffect(() => {
    if (verifyExistingPayment) { setLoading(false); return; }
    // The card already parsed these terms. Creation still reads a fresh quote under the purchase lock.
    if (!revision && fast?.cardQuote) {
      setQuote(fast.cardQuote);
      setPrice(fast.cardQuote.priceMinor);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    let active = true;
    void loadZeroOfferQuote(offerKey, controller.signal).then(value => {
      if (active) { setQuote(value); setPrice(value.priceMinor); setLoading(false); }
    }).catch(() => {
      if (active) { if (fast) cancelFastIntent(fast.id); setFastActive(false); setError('Не удалось подтвердить цену и доступность. Обновите данные.'); setLoading(false); }
    }).finally(() => clearTimeout(timeout));
    return () => { active = false; controller.abort(); clearTimeout(timeout); };
  }, [offerKey, revision, fast, verifyExistingPayment]);

  const submit = useCallback(async (checkOnly = false, automatic = false, reopen = false, cancel = false, verifyMissing = false) => {
    if (!authenticated || busy.current || (!checkOnly && !resuming && (blocked || loading || price === null || ((offer.billingOptionId === 'annual' || patriotsPendingBenefits) && !terms)))) return;
    if (reopen || verifyMissing || cancel) setManualCheck(true);
    busy.current = true; onBusy(true); setProcessing(true); setError(null);
    let operationActive = true;
    let dismissMessage: string | null = null;
    let navigating = false;
    const guard = cardResume.current;
    cardResume.current = undefined;
    const session = checkoutSessionToken();
    try {
      if (verifyExistingPayment && !session) throw new StorefrontPaymentError('Войдите в аккаунт, чтобы проверить оплату.');
      if (automatic) {
        if (!session || !fast) throw new StorefrontPaymentError('Войдите в аккаунт перед оплатой.');
        await verifyFastCheckoutSession(fast, checkoutIdentity);
        if (checkoutSessionToken() !== session || !alive.current || !authReady.current || document.hidden) {
          throw new StorefrontPaymentError('Аккаунт изменился. Подтвердите покупку в текущем аккаунте.');
        }
        if (fast.resume ? !claimFastResume(fast.id) : !quote || !claimFastIntent(fast.id, quote)) throw new StorefrontPaymentError('Подтвердите предложение заново.');
      }
      if (checkOnly && !verifyExistingPayment) {
        const result = await withZeroDeadline(confirmZeroPayment(offerKey));
        if (alive.current) setMessage(result.message);
        return;
      }
      const phone = await withZeroDeadline(resolveCheckoutPhone(session, Boolean(offer.promo || offer.liveProductId || offer.target?.directProductId)), 12_000);
      if (!alive.current || !authReady.current) return;
      if (guard && !guard()) { setMessage('Счёт изменился. Откройте его заново.'); return; }
      const canProceed = () => operationActive && alive.current && authReady.current && checkoutSessionToken() === session
        && (!(offer.promo || offer.liveProductId || offer.target?.directProductId) || checkoutTransportMatches(session))
        && (!verifyExistingPayment || !!session && !document.hidden)
        && (!automatic || !!fast && readFastIntent(fast.id)?.phase === 'claimed' && !document.hidden);
      if (verifyExistingPayment && (subHabRecovery || offer.promo) && !cancel) {
        const result = await withZeroDeadline(recoverInvoice(offerKey, phone, canProceed, reopen && !automatic,
          (reopen || verifyMissing) && !automatic || Boolean(offer.promo && fast?.resume)), RA_BOOST_CREATE_DEADLINE_MS);
        if (!canProceed()) return;
        if (result.status === 'active') setReviewOnly(false);
        if ('reviewOnly' in result && result.reviewOnly) setReviewOnly(true);
        if (result.status==='redirect') {
          if (guard && !guard(result)) { setMessage('Счёт изменился. Откройте его заново.'); return; }
          bankRedirect.current = true;
          window.location.assign(result.paymentUrl);
          navigating=true;
          return;
        }
        if (result.status==='paid' || result.status==='restart' || result.status==='idle') {
          if (offerKey === 'residency' && result.status === 'paid') notifyResidencyReady();
          clearSubHabCheckoutReturn(offerKey);
          dismissMessage=result.message || 'Проверка завершена. Выберите подписку.';
        } else {
          setFastActive(false);
          setMessage(result.message);
          if (resuming || automatic) dismissMessage=result.message;
        }
        return;
      }
      let result: Awaited<ReturnType<typeof createZeroPayment>> | Awaited<ReturnType<typeof resumeZeroPayment>> = verifyExistingPayment
        ? await withZeroDeadline(resumeZeroPayment(offerKey, phone, canProceed, cancel ? 'cancel' : checkOnly && cabinetReturn ? 'status-only' : reopen || resuming && (!leto || fast?.resume) ? 'resume' : 'status-only'), leto ? 38_000 : undefined)
        : await withZeroDeadline(createZeroPayment(offerKey, phone, price!, canProceed, quote),
          offerKey === 'ra-boost' || subHabRecovery ? RA_BOOST_CREATE_DEADLINE_MS : leto ? 38_000 : undefined);
      if (!canProceed()) return;
      if (verifyExistingPayment && !subHabRecovery && !offer.promo && !leto && !cancel && result.status === 'pending'
        && (reopen || verifyMissing || fast?.resume || resumeExisting)) {
        const recovered = await withZeroDeadline(recoverInvoice(offerKey, phone, canProceed, false, true), RA_BOOST_CREATE_DEADLINE_MS);
        if (!canProceed()) return;
        if (recovered.status === 'restart' || recovered.status === 'paid' || recovered.status === 'pending') result = recovered;
      }
      if (cabinetResidency && result.status === 'paid') notifyResidencyReady();
      if ((subHabRecovery || leto) && (result.status === 'restart' || result.status === 'paid')) clearSubHabCheckoutReturn(offerKey);
      // A check never authorizes a second purchase, even after a verified expiry.
      if (result.status === 'restart') {
        if (offerKey === ORBIT_OFFER_KEY) clearOrbitCheckoutReturn();
        else if (!subHabRecovery && !leto) clearSubHabCheckoutReturn(offerKey);
        dismissMessage = result.message;
      }
      setBlocked(true);
      if (result.status === 'redirect') {
        window.location.assign(result.paymentUrl);
        navigating = true;
        bankRedirect.current = offerKey === ORBIT_OFFER_KEY || subHabRecovery;
      }
      else { setFastActive(false); setMessage(result.message); if (resuming || automatic || (checkingDirectPayment || subHabRecovery) && result.status === 'paid') dismissMessage = result.message; }
    } catch (failure) {
      if (fast) cancelFastIntent(fast.id);
      if (alive.current) {
        setFastActive(false);
        setBlocked(verifyExistingPayment || hasZeroAttempt(offerKey));
        const message = failure instanceof Error ? failure.message : 'Не удалось проверить результат. Попробуйте проверить статус позже.';
        setError(message); if (resuming || automatic) dismissMessage = message;
      }
    } finally {
      operationActive = false;
      busy.current = false; onBusy(false);
      if (alive.current) {
        setProcessing(false);
        if (!navigating && (resuming || automatic)) dismissMessage ||= checkingDirectPayment
          ? 'Проверка прервана. Нажмите «Проверить оплату», чтобы повторить.'
          : 'Переход к оплате прерван. Нажмите «Оплатить», чтобы продолжить.';
        if (dismissMessage) dismissCheckout(dismissMessage);
      }
    }
  }, [authenticated, blocked, loading, price, offer.billingOptionId, patriotsPendingBenefits, terms, onBusy, offerKey, quote, fast, checkoutIdentity, resuming, resumeExisting, checkingDirectPayment, subHabRecovery, leto, cabinetResidency, cabinetReturn, verifyExistingPayment, dismissCheckout, offer.promo, offer.liveProductId, offer.target?.directProductId]);

  useEffect(() => {
    if (!fast || !fastActive || fastStarted.current) return;
    if (!fast.resume && blocked) {
      cancelFastIntent(fast.id);
      setFastActive(false);
      return;
    }
    if (!fast.resume && (loading || !quote)) return;
    try {
      if (fast.resume) { if (!armFastResume(fast.id)) throw new Error('Нажмите кнопку покупки заново.'); }
      else bindFastQuote(fast.id, quote!);
    }
    catch (failure) {
      cancelFastIntent(fast.id); setFastActive(false);
      dismissCheckout(failure instanceof Error ? failure.message : 'Подтвердите предложение заново.'); return;
    }
    if (!authenticated || authEvent.pending || !foreground) return;
    if (!fast.initialIdentity && !fast.sessionBinding && !checkoutIdentity) {
      cancelFastIntent(fast.id); setFastActive(false); dismissCheckout('Войдите заново и нажмите кнопку оплаты.'); return;
    }
    if (!fast.resume && (offer.billingOptionId === 'annual' || patriotsPendingBenefits) && !terms) return;
    fastStarted.current = true;
    void submit(false, true);
  }, [fast, fastActive, blocked, leto, cabinetResidency, loading, quote, authenticated, authEvent.pending, checkoutIdentity, foreground, submit, offerKey, offer.billingOptionId, patriotsPendingBenefits, terms, dismissCheckout]);

  useEffect(() => {
    if (manualCheck || (!cabinetReturn && !subHabBankReturn && !(statusOnly && subHabRecovery)) || !authenticated || !foreground) return;
    if (!checkedBankReturn.current) {
      checkedBankReturn.current = true;
      cardResume.current = subHabRecovery && !subHabBankReturn ? pendingClick.current?.() : undefined;
      void submit(true, false, !!cardResume.current);
    }
    // Only poll real bank returns with a known invoice. An unresolved lookup cannot create its ID.
    if (subHabRecovery && (!subHabBankReturn || !hasCheckableSubHabAttempt(offerKey))) return;
    if (offerKey === 'residency') {
      const timers = [2000, 4000, 7000, 12000, 20000, 35000, 65000].map(ms => window.setTimeout(() => {
        if (!document.hidden && !busy.current && alive.current) void submit(true);
      }, ms));
      return () => timers.forEach(id => window.clearTimeout(id));
    }
    if (!subHabRecovery) return;
    const timer=setInterval(()=>{if (!document.hidden && !busy.current) void submit(true);},30000);
    return ()=>clearInterval(timer);
  }, [manualCheck, cabinetReturn, offerKey, subHabBankReturn, subHabRecovery, statusOnly, authenticated, foreground, submit]);

  // A saved same-page purchase may resume on reload; this path can only read it.
  useEffect(() => {
    if (!resumeExisting || fast || fastStarted.current || !fastActive || !authenticated || !foreground) return;
    fastStarted.current = true;
    void submit();
  }, [resumeExisting, fast, fastActive, authenticated, foreground, submit]);

  return <dialog ref={dialog} className="subscription-auth-block ph-zero-dialog" aria-labelledby="ph-zero-title"
    onCancel={event => { event.preventDefault(); if (!busy.current) onClose(); }}>
    <button type="button" className="subscription-auth-close" aria-label="Закрыть оформление" disabled={processing} onClick={onClose}>×</button>
    <h2 id="ph-zero-title">{checkingDirectPayment ? (authenticated ? 'Проверка оплаты' : 'Вход для проверки оплаты') : fastActive ? authenticated && !resuming && (offer.billingOptionId === 'annual' || patriotsPendingBenefits) && !terms ? 'Подтвердите условия' : authenticated || auth.isRestoringSession ? 'Готовим оплату' : 'Вход для оплаты' : 'Оформление подписки'}</h2>
    <p className="ph-zero-summary">{offer.label} · {offer.period}</p>
    <p className="ph-zero-price">{verifyExistingPayment ? (fastActive ? 'Проверяем оплату…' : reopenSavedPayment ? 'Сохранённый счёт' : 'Проверьте статус сохранённого счёта') : resuming ? 'Продолжаем оплату…' : price === null ? (loading ? 'Проверяем предложение…' : 'Цена недоступна') : `${new Intl.NumberFormat('ru-RU').format(price / 100)} ₽`}</p>
    {offer.liveProductId && quote && <p>{offerKey === 'residency' ? 'Резидентство действует 30 дней с момента оплаты. Скидка появится после подтверждения платежа.'
      : `Срок действия — ${offer.period}. На активацию — ${quote.activationDays} дн.`}</p>}
    {offer.promo && <p>Акционная цена. Применимость предложения проверяется при оформлении.</p>}
    {patriotsPendingBenefits && <p>Подписка содержит 30 посещений на 30 дней. Бесплатный час и скидки при записи пока не действуют; дата запуска не определена. Лига «Время на друзей» не списывает посещения из подписки.</p>}
    {error && <p className="auth-error" role="alert">{error}</p>}
    {(message || blocked && !fastActive) && <p role="status">{message || ZERO_PENDING_MESSAGE}</p>}
    {auth.isRestoringSession ? <p role="status">Проверяем вход…</p> : !authenticated ? (!fastActive || resuming || quote ? <AuthForm onLogin={() => {}} /> : <p role="status">Проверяем предложение…</p>) :
      reviewOnly ? <button className="auth-btn" type="button" disabled={processing}
        onClick={event => { if (event.nativeEvent.isTrusted) void submit(true); }}>
        {processing ? 'Проверяем статус…' : 'Проверить статус оплаты'}
      </button> : <>
      {!blocked && offer.billingOptionId === 'annual' && <label className="ph-zero-consent">
        <input type="checkbox" checked={terms} disabled={processing} onChange={event => setTerms(event.target.checked)} />
        <span>Я ознакомился(ась) и согласен(на) с условиями годовой подписки</span>
      </label>}
      {!blocked && patriotsPendingBenefits && <label className="ph-zero-consent">
        <input type="checkbox" checked={terms} disabled={processing} onChange={event => setTerms(event.target.checked)} />
        <span>Я понимаю, что бесплатный час и скидки пока не действуют, а дата запуска не определена.</span>
      </label>}
      {fastActive && <p role="status">{processing ? (checkingDirectPayment ? 'Проверяем статус счёта…' : 'Готовим ссылку банка…') : !resuming && (offer.billingOptionId === 'annual' || patriotsPendingBenefits) && !terms ? 'Подтвердите условия — затем откроется банк.' : 'Проверяем предложение и вход…'}</p>}
      {!blocked && !fastActive && <button className="auth-btn" type="button" disabled={loading || price === null || processing || ((offer.billingOptionId === 'annual' || patriotsPendingBenefits) && !terms)} onClick={event => {
        if (offerKey !== ORBIT_OFFER_KEY || event.nativeEvent.isTrusted) void submit();
      }}>
        {processing ? 'Создаём оплату…' : fast && price !== null ? `Оплатить ${new Intl.NumberFormat('ru-RU').format(price / 100)} ₽` : 'Перейти к оплате'}
      </button>}
      {blocked && !fastActive && <button className="auth-btn" type="button" disabled={processing} onClick={event => {
        if (reopenSavedPayment) {
          if (event.nativeEvent.isTrusted) void submit(true, false, true);
        } else if (event.nativeEvent.isTrusted) void submit(true, false, false, false, true);
      }}>
        {processing ? 'Проверяем статус…' : reopenSavedPayment ? 'Продолжить оплату' : 'Проверить статус оплаты'}
      </button>}
      {reopenSavedPayment && subHabRecovery && canCancelSavedSubHabCheckout(offerKey)
        && <button className="ph-zero-refresh" type="button" disabled={processing}
          onClick={event => { if (event.nativeEvent.isTrusted) void submit(true, false, false, true); }}>
          Отменить неоплаченную ссылку
        </button>}
      {reopenSavedPayment && (subHabRecovery || leto) && <button className="ph-zero-refresh" type="button" disabled={processing}
        onClick={event => { if (event.nativeEvent.isTrusted) void submit(true, false, false, false, true); }}>
        {subHabRecovery && SUB_HAB_RECOVERY_ENABLED && offerKey !== 'friendship' ? 'Сверить предыдущую покупку' : 'Проверить статус оплаты'}
      </button>}
    </>}
    {!blocked && !loading && !processing && <button className="ph-zero-refresh" type="button" onClick={() => { setError(null); setQuote(null); setPrice(null); setLoading(true); setRevision(value => value + 1); }}>Обновить данные</button>}
    <p className="ph-zero-caption">{processing ? 'Дождитесь результата. Не закрывайте страницу.' : blocked && !fastActive ? 'Проверка статуса не создаёт новую покупку.' : checkingDirectPayment ? 'Можно вернуться к действующей ссылке на оплату сохранённого счёта.' : fastActive ? 'После входа откроется защищённая страница банка для выбранной подписки.' : 'После подтверждения откроется защищённая страница банка.'}</p>
    <a className="ph-zero-cabinet" href={resolvePromoCabinetUrl(window.location.href, CABINET_URL)}>Личный кабинет</a>
  </dialog>;
}
