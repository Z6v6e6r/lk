import { useEffect, useState } from 'react';
import { isCheckoutOpen, resumeCheckout } from '../components/subscription-storefront/zeroCheckoutMount';
import { RESIDENCY_OFFER_KEY } from './residencyPurchase';
import '../components/subscription-storefront/storefront-auth-overlay.css';
import './residency-purchase.css';

/** The old bank return restores the legacy transaction on the account that started it. */
export function ResidencyPurchasePage() {
  const [notice, setNotice] = useState<string | null>(null);
  function recover() {
    try {
      setNotice(resumeCheckout(RESIDENCY_OFFER_KEY) || isCheckoutOpen() ? null
        : 'Сохранённая покупка не найдена в этом браузере. Проверьте абонемент в личном кабинете.');
    } catch {
      setNotice('Не удалось проверить покупку. Попробуйте ещё раз или обратитесь в службу поддержки.');
    }
  }
  useEffect(() => {
    const onNotice = (event: Event) => {
      const message = (event as CustomEvent<unknown>).detail;
      if (typeof message === 'string') setNotice(message);
    };
    window.addEventListener('padlhub:checkout-notice', onNotice);
    recover();
    return () => window.removeEventListener('padlhub:checkout-notice', onNotice);
  }, []);
  return <main className="ph-residency-purchase">
    <article className="ph-residency-card" aria-labelledby="ph-residency-title">
      <h1 id="ph-residency-title" className="ph-residency-badge">
        <span className="ph-residency-plus" aria-hidden="true">+</span>
        <span>Резидент</span>
      </h1>
      <p>Ранее начатая покупка Резидентства</p>
      <button className="ph-residency-cta" type="button" onClick={recover}>Проверить прежнюю покупку</button>
      {notice && <p role="status">{notice}</p>}
    </article>
  </main>;
}
