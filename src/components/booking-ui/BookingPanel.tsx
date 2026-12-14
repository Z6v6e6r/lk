import { useEffect, useId, useState, type ComponentProps } from "react";
import { Modal } from "../UI/Modal";
import { BookingChoices, type BookingMethod } from "./BookingChoices";
import { money } from "./bookingMethods";
import { PurchaseOfferLayout } from "./PurchaseOfferLayout";
import { apiFetchTournamentSubscriptionStatus, apiGetSubscriptionProduct } from "../../utils/apiClient";
import { RESIDENCY_PRODUCT_ID } from "../../residency/residencyPurchase";
import {
  canContinue, FRIENDSHIP_TWO_HOURS_PRODUCT_ID, friendshipBillingOptions,
  parseFriendshipTwoHoursProduct, readSubHabProductPrice,
} from "../subscription-storefront/catalog";
import resident from "../subscription-storefront/assets/plan-art/resident.svg?inline";
import ra from "../subscription-storefront/assets/plan-art/ра.svg?inline";
import friendship from "./friendship.svg?inline";
import friendshipTwo from "./friendship-2.svg?inline";

type Props = ComponentProps<typeof BookingChoices>;
type Plan = { id: string; name: string; price: number; badge: string; benefits: string[][] };

// Only read inventory on demand. Product prices never take part in the host's booking quote.
async function readPlans(residency: boolean, game: boolean, signal: AbortSignal): Promise<Plan[]> {
  if (residency) {
    const result = await apiGetSubscriptionProduct(RESIDENCY_PRODUCT_ID, { signal, fresh: true });
    const price = !result.error && readSubHabProductPrice(result.data, RESIDENCY_PRODUCT_ID, 30);
    return price ? [{ id: "residency", name: "Резидентство", price, badge: resident, benefits: [
      ["30%", "Скидка на создание открытой игры и участие в ней"],
      ["50%", "Игра + тренер, групповые тренировки, лига «Время на друзей», турниры ПадлхАБ"],
    ] }] : [];
  }
  const [inventory, product, twoHours] = await Promise.all([
    apiFetchTournamentSubscriptionStatus({}, { signal }),
    game ? apiGetSubscriptionProduct(FRIENDSHIP_TWO_HOURS_PRODUCT_ID, { signal }) : null,
    game ? apiFetchTournamentSubscriptionStatus({ counterKey: "friendship_two_hours" }, { signal }) : null,
  ]);
  const statuses = !inventory.error && Array.isArray(inventory.data) ? inventory.data : [];
  const plans: Plan[] = [];
  if (game) {
    const exact = !twoHours?.error && twoHours?.data?.filter(row => row.counterKey === "friendship_two_hours");
    const options = friendshipBillingOptions([
      ...statuses.filter(row => row.counterKey === "friendship"), ...(exact && exact.length === 1 ? exact : []),
    ], false, product && !product.error ? parseFriendshipTwoHoursProduct(product.data) : null);
    for (const option of options) {
      if (!option.priceMinor || option.ctaDisabled || option.id === "annual") continue;
      const two = option.id === "monthly-two-hours";
      plans.push({ id: two ? "friendship-2" : "friendship", name: two ? "Дружба 2.0" : "Дружба", price: option.priceMinor,
        badge: two ? friendshipTwo : friendship, benefits: [
          [two ? "2 ч" : "1 ч", "Ваша доля в открытой игре в пределах дневного лимита"],
          ["30%", "Скидка на платное время игры"], ["50%", "Скидка на групповые тренировки и турниры, кроме ПРО"],
        ] });
    }
  }
  const available = statuses.filter(row => row.counterKey === "ra");
  const status = available[0];
  if (available.length === 1 && canContinue(status) && status.priceMinor) {
    plans.push({ id: "ra", name: "РА", price: status.priceMinor, badge: ra, benefits: [
      ["1 в день", "Игра до 1 часа, групповая тренировка или турнир"],
      ["¼", "В игре бесплатно только ваше участие"], ["30%", "Скидка на платное время игры после лимита"],
      ["50%", "Скидка на групповые и турниры после лимита. ПРО не входит"],
    ] });
  }
  return plans;
}

function Offer({ method, game, close }: { method: BookingMethod; game: boolean; close: () => void }) {
  const name = useId();
  const residency = method.id === "offer-residency";
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [selected, select] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => { controller.abort(); setPlans([]); }, 12000);
    void readPlans(residency, game, controller.signal).catch(() => []).then(value => {
      clearTimeout(timeout);
      if (!controller.signal.aborted) setPlans(value);
    });
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [game, residency]);
  const plan = plans?.find(item => item.id === selected) || plans?.[0];
  return <Modal isOpen onClose={close} title={residency ? "Резидентство" : "Подписка"}
    variant="fullscreen" bodyClassName="matrix-purchase-modal">
    <PurchaseOfferLayout footer={<>
      <button type="button" className="matrix-confirm" disabled={method.disabled}
        onClick={method.run}>Открыть витрину</button>
      <p>Оформление оплачивается отдельно. После активации вернитесь к событию и проверьте стоимость записи.</p>
    </>}>
      {!plans ? <p role="status">Загружаем тарифы…</p> : !plan
        ? <p role="status">Не удалось подтвердить доступный тариф. Проверьте условия на витрине.</p>
        : <>
          {!residency && <fieldset className="matrix-subscription-plans">
            <legend>Выберите подписку</legend>
            {plans.map(item => <label key={item.id} className={`matrix-subscription-plan ${plan === item ? "is-selected" : ""}`}>
              <input type="radio" name={name} checked={plan === item} onChange={() => select(item.id)} />
              <span className="matrix-subscription-plan-copy"><strong>{item.name}</strong><span>30 дней</span></span>
              <span className="matrix-subscription-plan-total"><strong>{money(item.price)}</strong></span>
            </label>)}
          </fieldset>}
          <section className={`matrix-purchase-benefits matrix-residency-card ${residency ? "" : "matrix-subscription-card"}`}
            data-subscription-plan={plan.id}>
            <h2 className="matrix-residency-badge"><img className="matrix-product-badge" src={plan.badge} alt={plan.name} /></h2>
            <p className="matrix-residency-price"><strong>{money(plan.price)}</strong><span> / 30 дней</span></p>
            <ul className="matrix-residency-discounts">
              {plan.benefits.map(([label, benefit]) => <li key={label}><strong>{label}</strong><span>{benefit}</span></li>)}
            </ul>
            {residency && <div className="matrix-residency-equipment">
              <h3>На время игры</h3>
              {["Ракетка", "Полотенце"].map(item => <div key={item}><span>{item}</span>
                <span className="matrix-residency-included" role="img" aria-label="Включено" /></div>)}
            </div>}
            <details className="matrix-residency-terms">
              <summary>Условия<span aria-hidden="true">⌄</span></summary>
              <ul className="matrix-residency-limits">
                <li>Скидки Резидентства и подписки не суммируются.</li>
                <li>Льготы не применяются при оплате всего корта за всех игроков.</li>
                <li>Доступность зависит от события и остатка лимита.</li>
              </ul>
            </details>
          </section>
        </>}
    </PurchaseOfferLayout>
  </Modal>;
}

export function BookingPanel(props: Props) {
  const [offer, show] = useState<string | null>(null);
  const current = props.methods.find(m => m.offer && !m.disabled && JSON.stringify(m) === offer);
  const methods = props.methods.map(m => m.offer ? { ...m, run: () => show(JSON.stringify(m)) } : m);
  return <>
    <BookingChoices {...props} methods={methods} />
    {current && <Offer method={current} game={props.service === "game"} close={() => show(null)} />}
  </>;
}
