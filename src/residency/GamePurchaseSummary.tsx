import type { SubscriptionPriceTarget } from "../components/games/subscriptionPricePreview";
import "./game-purchase-summary.css";

const price = (minor: number) => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(minor / 100) + " ₽";

// BOOKING V2 02000ad7. The estimate never authorizes or prices a SERVICE debit.
export function GamePurchaseSummary({ target, basePriceMinor }: { target: SubscriptionPriceTarget; basePriceMinor: number }) {
  const estimate = basePriceMinor - Math.floor(basePriceMinor * 30 / 100);
  return <section className="ph-game-offer" aria-label="Стоимость записи с Резидентством">
    <h2>Резидентство</h2>
    <p><strong>790 ₽</strong> / 30 дней</p>
    <div><b>30%</b> Скидка на создание и участие в игре</div>
    <details><summary>Условия</summary>
      Скидка действует на вашу долю. Она не суммируется с другими подписками и не распространяется на оплату всего корта.
    </details>
    <h3>{target.targetKind === "NEW_GAME" ? "Создание игры" : "Участие в игре"} · {target.durationMinutes} мин</h3>
    <dl>
      <div><dt>Полная цена участия</dt><dd><del>{price(basePriceMinor)}</del></dd></div>
      <div><dt>С Резидентством, ориентировочно</dt><dd>{price(estimate)}</dd></div>
      <div><dt>Резидентство</dt><dd>790 ₽</dd></div>
      <div><dt>Итого, ориентировочно</dt><dd>{price(estimate + 79000)}</dd></div>
    </dl>
    <p>Сейчас вы оплачиваете только Резидентство. Место не резервируется. После активации проверьте доступность и подтвердите итоговую цену игры отдельно.</p>
  </section>;
}
