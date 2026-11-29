import { useEffect, useId, useRef, useState } from "react";
import { money } from "./bookingOptionPresentation";
import { isRaBoostOrderId } from "./raBoostOrderHandoff";
import type { CheckoutReviewProgress } from "./raBoostCheckoutProgress";
import {
  nextCheckoutStep,
  type CheckoutProduct,
} from "./checkoutSequence";

export type CheckoutReviewSelection = {
  event: string;
  details?: string;
  method: string;
  amountMinor: number;
  visits: boolean;
  terms: string;
  purchase?: { product: CheckoutProduct; scope: string; targetKey: string };
};

const purchaseMessages = {
  unverified: "Статус покупки ещё не подтверждён. Сначала проверьте этот заказ.",
  payment: "Ожидаем подтверждение оплаты продукта.",
  activation: "Оплата подтверждена. Ждём активацию, чтобы пересчитать участие.",
  closed: "Заказ закрыт. Запись на событие не началась.",
  refresh: "Продукт активирован. Проверяем наличие мест и стоимость участия.",
  unavailable: "Событие больше недоступно. Купленный продукт остаётся в вашем личном кабинете.",
} as const;

export function CheckoutReview({ selection, close, progress, onProductReview, onCheckOrder, onForgetOrder }: {
  selection: CheckoutReviewSelection;
  close: () => void;
  progress?: CheckoutReviewProgress;
  onProductReview?: () => void;
  onCheckOrder?: (id: string) => boolean;
  onForgetOrder?: () => void;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [showPayment, setShowPayment] = useState(false);
  const [orderId, setOrderId] = useState("");
  const [checking, setChecking] = useState(false);
  const [orderUnattached, setOrderUnattached] = useState(false);
  const product = selection.purchase?.product;
  const matchingProgress = product && progress && progress.purchase.product.id === product.id
    && progress.purchase.product.amountMinor === product.amountMinor ? progress : null;
  const next = matchingProgress && selection.purchase && nextCheckoutStep(
    matchingProgress.purchase, matchingProgress.status, matchingProgress.quote,
    { ...selection.purchase, now: matchingProgress.now },
  );
  const confirmedQuote = next === "confirm" && matchingProgress?.quote?.status === "available" ? matchingProgress.quote : null;
  const eventAmount = confirmedQuote?.amountMinor ?? selection.amountMinor;
  const productReview = product && !showPayment && !next;
  const eventReview = !product || !!confirmedQuote;
  const heading = productReview ? product.name
    : eventReview ? (selection.visits || eventAmount === 0 ? "Подтверждение записи" : "Оплата записи")
    : next ? "Проверка покупки" : "Оплата продукта";

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, []);

  return (
    <dialog ref={dialog} className="matrix-checkout-dialog" aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); close(); }}>
      <div className="matrix-purchase-offer">
        <header className="matrix-checkout-header">
          <h2 id={titleId}>{heading}</h2>
          <button type="button" className="matrix-back" aria-label="Закрыть окно" onClick={close}>Закрыть</button>
        </header>
        <div className="matrix-purchase-scroll">
          {productReview && (
            <section className="matrix-purchase-benefits">
              <h3>{money(product.amountMinor)} за {product.durationDays} дней</h3>
              <p>После оплаты и активации проверим место и заново рассчитаем стоимость участия.</p>
            </section>
          )}
          <section className="matrix-purchase-booking">
            <h3>{selection.event}</h3>
            {selection.details && <p>{selection.details}</p>}
            <p>{selection.method}</p>
            {eventReview ? (
              <>
                <dl className="matrix-order-lines"><div className="matrix-order-total">
                  <dt>Участие</dt><dd>{selection.visits ? "По абонементу" : eventAmount === 0 ? "0 ₽" : money(eventAmount)}</dd>
                </div></dl>
                <details className="matrix-booking-terms"><summary>Условия записи</summary><p>{selection.terms}</p></details>
              </>
            ) : next ? (
              <p role="status">{next === "confirm" ? purchaseMessages.refresh : purchaseMessages[next]}</p>
            ) : product && (
              <dl className="matrix-order-lines">
                <div><dt>Сейчас · {product.name}</dt><dd>{money(product.amountMinor)}</dd></div>
                <div><dt>После активации · участие, предварительно</dt><dd>{money(selection.amountMinor)}</dd></div>
              </dl>
            )}
          </section>
        </div>
        <footer className="matrix-purchase-footer">
          {productReview ? (
            <button type="button" className="matrix-confirm" onClick={() => { onProductReview?.(); setShowPayment(true); }}>К оплате продукта</button>
          ) : eventReview ? (
            <button type="button" className="matrix-confirm" disabled>
              {selection.visits || eventAmount === 0 ? "Подтвердить запись" : `Записаться за ${money(eventAmount)}`}
            </button>
          ) : !next && product && (
            <>
              <button type="button" className="matrix-confirm" disabled>Оплатить {money(product.amountMinor)}</button>
              {showPayment && onCheckOrder && <form className="matrix-order-status-form" onSubmit={event => {
                event.preventDefault();
                const attached = onCheckOrder(orderId.trim());
                setChecking(attached);
                setOrderUnattached(!attached);
              }}>
                <label>Номер существующего заказа Viva
                  <input value={orderId} onChange={event => setOrderId(event.target.value)} maxLength={36} />
                </label>
                <button type="submit" disabled={checking || !isRaBoostOrderId(orderId.trim())}>Проверить статус заказа</button>
                {checking && <p role="status">Проверяем заказ в Viva…</p>}
                {orderUnattached && <p role="status">Не удалось привязать этот заказ к записи.</p>}
              </form>}
            </>
          )}
          {(next === "unverified" || next === "closed") && onForgetOrder && (
            <button type="button" className="matrix-back" onClick={onForgetOrder}>Проверить другой заказ</button>
          )}
          <button type="button" className="matrix-back" onClick={
            showPayment && !next ? () => setShowPayment(false) : close
          }>{showPayment && !next ? "К условиям продукта" : "Вернуться к выбору способа"}</button>
          <p>Предпросмотр. Запись и оплата отключены.</p>
        </footer>
      </div>
    </dialog>
  );
}
