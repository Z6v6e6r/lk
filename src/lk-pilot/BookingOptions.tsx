import { useEffect, useId, useRef, useState } from "react";
import { usePilotComparisonScope } from "./PilotSession";
import { CheckoutReview, type CheckoutReviewSelection } from "./CheckoutReview";
import { useRaBoostCheckout } from "./raBoostCheckout";
import { attachRaBoostVivaOrder, forgetRaBoostVivaOrder, resumeRaBoostOrder } from "./raBoostOrderHandoff";
import { money, type BookingOption } from "./bookingOptionPresentation";
import { useRaBoostPreview, useUnexpiredRaBoost } from "./useRaBoostPreview";
import { pilotOfferSelectionKey, quoteFreshnessTime, quoteTime, type PilotOfferTarget, type RaBoostPreview } from "./raBoostPreview";

export const comparisonCategories = ["game", "training", "tournament"] as const;
type ComparisonCategory = typeof comparisonCategories[number];

type ComparisonQuote = {
  title: string;
  amountMinor: number | null;
  options: BookingOption[];
  regularLabel?: string;
  regularDetail?: string;
  terms?: string;
  explanations?: string[];
  boost?: RaBoostPreview | null;
  expiresAt: number;
  scope: string;
};

function comparisonKey(category: ComparisonCategory) {
  return `lk1-pilot-comparison-v2:${category}`;
}

export function readComparisonQuote(category: ComparisonCategory, scope: string | null): ComparisonQuote | null {
  if (!scope) return null;
  try {
    const value = JSON.parse(sessionStorage.getItem(comparisonKey(category)) ?? "null") as ComparisonQuote | null;
    return value && value.scope === scope && value.expiresAt > quoteFreshnessTime() && Array.isArray(value.options) ? value : null;
  } catch {
    return null;
  }
}

function storeComparisonQuote(category: ComparisonCategory, snapshot: string, scope: string) {
  try {
    sessionStorage.setItem(comparisonKey(category), JSON.stringify({
      ...JSON.parse(snapshot), scope, expiresAt: quoteTime() + 15_000,
    }));
  } catch {
    // Event prices remain available when browser storage is unavailable.
  }
}

export function BookingOptions({
  title, eventDetails, canReview = true, amountMinor, options = [], loading = false, category, regularLabel = "Полная цена",
  regularDetail, terms = "Можно выбрать один способ записи.", explanations = [], onRefresh, offerTarget = null, comparisonBoost,
}: {
  title: string;
  eventDetails?: string;
  canReview?: boolean;
  amountMinor: number | null;
  options?: BookingOption[];
  loading?: boolean;
  category?: ComparisonCategory;
  regularLabel?: string;
  regularDetail?: string;
  terms?: string;
  explanations?: string[];
  onRefresh?: () => void;
  offerTarget?: PilotOfferTarget | null;
  comparisonBoost?: RaBoostPreview | null;
}) {
  const groupId = useId();
  const scope = usePilotComparisonScope();
  const [selection, setSelection] = useState<string | null>(null);
  const [openedReview, setOpenedReview] = useState<string | null>(null);
  const [quoteClock, setQuoteClock] = useState(quoteFreshnessTime);
  const [checkout, setCheckout] = useState<{
    selection: CheckoutReviewSelection;
    target: PilotOfferTarget;
    key: string;
  } | null>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const freshBoost = useRaBoostPreview(canReview ? offerTarget : null, scope);
  const regular: BookingOption = { id: "regular", name: regularLabel, amountMinor, benefit: regularDetail };
  const choices = [regular, ...options]
    .filter((option) => Number.isSafeInteger(option.amountMinor) && Number(option.amountMinor) >= 0
      && (option.expiresAt === undefined || option.expiresAt > quoteClock));
  const basePriceConfirmed = (price: number) => choices.some((option) => option.amountMinor === price);
  const cheapest = choices.filter(option => option.visitsLeft === undefined).reduce<BookingOption | undefined>((best, option) =>
    !best || option.amountMinor! < best.amountMinor! ? option : best, undefined);
  const candidateBoost = useUnexpiredRaBoost(freshBoost ?? comparisonBoost);
  const boost = candidateBoost && basePriceConfirmed(candidateBoost.basePriceMinor) && cheapest
    && candidateBoost.participationAmountMinor < cheapest.amountMinor! ? candidateBoost : null;
  const included = boost?.mode === "included";
  const boostOption: BookingOption | null = boost && {
    id: "ra-boost",
    name: included ? (boost.basePlan === "residency" ? "С Резидентством и РАбуста" : "С подпиской и РАбуста")
      : `Запись с подпиской от ${boost.participationAmountMinor === 0 ? "0 ₽" : money(boost.participationAmountMinor)}`,
    benefit: included ? undefined : "РАбуста",
    amountMinor: boost.participationAmountMinor,
    expiresAt: boost.expiresAt,
    basePriceMinor: included ? boost.basePriceMinor : undefined,
  };
  const replacedBase = included && boost && choices.find(option => option !== regular
    && option.amountMinor === boost.baseAmountMinor
    && (option.id === boost.baseSubscriptionId || option.id.startsWith(`quote:${boost.baseSubscriptionId}:`)));
  const visibleChoices = included && boostOption
    ? [...choices.filter(option => option !== replacedBase), boostOption] : choices;
  const selected = boostOption?.id === selection ? boostOption
    : visibleChoices.find((option) => option.id === selection) ?? (included ? boostOption : cheapest ?? choices[0]);
  const showOffer = Boolean(boost && !included && selected === boostOption);
  const targetKey = offerTarget ? pilotOfferSelectionKey(offerTarget) : null;
  const purchase = showOffer && boost && scope && targetKey === boost.selectionKey ? {
    product: { name: "РАбуста", id: boost.productId, amountMinor: boost.productAmountMinor, durationDays: boost.durationDays },
    scope,
    targetKey,
  } : undefined;
  const review: CheckoutReviewSelection | null = category && canReview && !loading && selected?.amountMinor != null && (!showOffer || purchase)
    ? { event: title, details: eventDetails, method: showOffer ? "Участие с РАбуста" : selected.name, amountMinor: selected.amountMinor,
      visits: selected.visitsLeft !== undefined, terms, purchase }
    : null;
  const reviewKey = review ? JSON.stringify([scope, targetKey, selected?.id, selected?.expiresAt, review]) : null;
  const activeCheckout = checkout?.selection.purchase?.scope === scope
    && checkout?.selection.purchase?.targetKey === targetKey ? checkout : null;
  const activeReview = activeCheckout?.selection || (review && openedReview === reviewKey ? review : null);
  const activeProduct = activeCheckout?.selection.purchase;
  const progress = useRaBoostCheckout(activeProduct ?? null, activeCheckout?.target ?? null);
  const activeProgress = !canReview && progress?.status?.state === "active" && activeProduct
    ? { ...progress, quote: { scope: activeProduct.scope, targetKey: activeProduct.targetKey,
      sourceOrderId: progress.purchase.orderId, status: "unavailable" as const } }
    : progress;
  const currentTarget = useRef(offerTarget);
  const reviewDetails = useRef({ title, eventDetails, terms });
  useEffect(() => { currentTarget.current = offerTarget; }, [offerTarget]);
  useEffect(() => { reviewDetails.current = { title, eventDetails, terms }; }, [title, eventDetails, terms]);
  useEffect(() => {
    const target = currentTarget.current;
    if (!scope || !targetKey || target?.targetKind !== "NEW_GAME") return;
    const restored = resumeRaBoostOrder(scope, targetKey);
    if (!restored) return;
    const details = reviewDetails.current;
    setCheckout({ target, key: targetKey, selection: { event: details.title, details: details.eventDetails,
      method: "Участие с РАбуста", amountMinor: 0, visits: false, terms: details.terms, purchase: restored } });
  }, [scope, targetKey]);
  const nextExpiry = choices.reduce((earliest, option) => Math.min(earliest, option.expiresAt ?? Infinity), Infinity);
  const closeReview = () => {
    setCheckout(null);
    setOpenedReview(null);
    window.requestAnimationFrame(() => reviewButton.current?.focus());
  };
  const hasValidOptions = choices.length > 0;
  const baseIndex = replacedBase ? options.indexOf(replacedBase) : -1;
  const snapshot = JSON.stringify({
    title, amountMinor, regularLabel, regularDetail, terms, explanations,
    boost: boost && { ...boost, baseSubscriptionId: baseIndex >= 0 ? `option-${baseIndex}` : "" },
    options: options.map((option, index) => ({ ...option, id: `option-${index}` })),
  });
  useEffect(() => {
    if (category && scope && !loading && hasValidOptions) storeComparisonQuote(category, snapshot, scope);
  }, [category, scope, loading, snapshot, hasValidOptions]);

  useEffect(() => {
    if ((checkout && !activeCheckout) || (openedReview && openedReview !== reviewKey && !activeCheckout)) {
      setCheckout(null);
      setOpenedReview(null);
      const frame = window.requestAnimationFrame(() => reviewButton.current?.focus());
      return () => window.cancelAnimationFrame(frame);
    }
  }, [activeCheckout, checkout, openedReview, reviewKey]);

  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const refreshClock = () => setQuoteClock(quoteFreshnessTime());
    let timer: number | undefined;
    const frame = window.requestAnimationFrame(() => {
      timer = window.setTimeout(refreshClock, Math.max(0, nextExpiry - quoteFreshnessTime()));
    });
    window.addEventListener("focus", refreshClock);
    document.addEventListener("visibilitychange", refreshClock);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      window.removeEventListener("focus", refreshClock);
      document.removeEventListener("visibilitychange", refreshClock);
    };
  }, [nextExpiry]);

  const renderOption = (option: BookingOption, offer = false) => (
    <label className={`matrix-option ${option.id === selected?.id ? "is-selected" : ""}`} key={option.id}>
      <input type="radio" name={groupId} checked={option.id === selected?.id}
        onChange={() => setSelection(option.id)} />
      <span className="matrix-option-copy"><strong>{option.name}</strong>{option.benefit && <span>{option.benefit}</span>}</span>
      <span className="matrix-option-value">
        {option.basePriceMinor != null && option.basePriceMinor > option.amountMinor! && (
          <span className="matrix-base-price matrix-option-base-price">
            <span>Полная цена</span><del>{money(option.basePriceMinor)}</del>
          </span>
        )}
        <strong>{option.visitsLeft !== undefined ? `Остаток: ${option.visitsLeft}`
          : option.amountMinor === 0 && !offer ? "Бесплатно" : money(option.amountMinor!)}</strong>
      </span>
    </label>
  );

  return (
    <section className="matrix-payment" aria-label={title} aria-busy={loading}>
      <header className="matrix-payment-heading"><h2>{title}</h2></header>
      <fieldset className="matrix-options">
        <legend>Выберите способ записи</legend>
        {visibleChoices.map((option) => renderOption(option))}
        {boostOption && !included && (
          <>
            <strong className="matrix-add-on-heading">Записаться с дополнительными опциями</strong>
            {renderOption(boostOption, true)}
          </>
        )}
      </fieldset>
      {(loading || !choices.length) && (
        <p role="status">{loading ? "Проверяем ваши подписки…" : "Стоимость пока не подтверждена."}</p>
      )}
      {explanations.length > 0 && (
        <details className="matrix-unavailable" open={options.length === 0}>
          <summary>Применимость льгот</summary>
          <ul>{explanations.map((explanation) => <li key={explanation}>{explanation}</li>)}</ul>
        </details>
      )}
      {onRefresh && <button className="game-summary-edit-button" type="button" onClick={onRefresh}>
        Обновить стоимость по подпискам
      </button>}
      {showOffer && boost && (
        <dl className="matrix-add-on-cost">
          <div><dt>Сначала · РАбуста, {boost.durationDays} дн.</dt><dd>{money(boost.productAmountMinor)}</dd></div>
          <div><dt>Участие после активации, предварительно</dt><dd>{money(boost.participationAmountMinor)}</dd></div>
        </dl>
      )}
      {category && !canReview && !loading && choices.length > 0 && (
        <p role="status">Для этого события сейчас нельзя продолжить запись.</p>
      )}
      <footer className="matrix-booking-footer">
        <button ref={reviewButton} className="matrix-confirm" type="button" disabled={!review}
          onClick={() => {
            if (selected?.expiresAt !== undefined && selected.expiresAt <= quoteFreshnessTime()) {
              setQuoteClock(quoteFreshnessTime());
              return;
            }
            setOpenedReview(reviewKey);
          }}>
          {showOffer ? "Посмотреть условия РАбуста" : "Посмотреть подтверждение записи"}
        </button>
        <details className="matrix-booking-terms"><summary>Условия записи <span aria-hidden="true">⌄</span></summary><p>{terms}</p></details>
        <p className="matrix-payment-footnote">Предпросмотр. Запись и оплата отключены.</p>
      </footer>
      {activeReview && <CheckoutReview key={activeCheckout?.key ?? reviewKey} selection={activeReview}
        close={closeReview} progress={activeProgress} onProductReview={() => {
          if (activeReview.purchase && offerTarget?.targetKind === "NEW_GAME" && reviewKey && !activeCheckout) {
            setCheckout({ selection: activeReview, target: offerTarget, key: reviewKey });
          }
        }} onCheckOrder={activeProduct ? id => attachRaBoostVivaOrder(activeProduct, id) : undefined}
        onForgetOrder={activeProduct ? () => { forgetRaBoostVivaOrder(activeProduct); closeReview(); } : undefined} />}
    </section>
  );
}
