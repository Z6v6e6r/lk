import { buyCatalogOnce } from "../subscription-storefront/catalogPayment";
import { useCallback, useEffect, useState, useRef } from "react";
import { Modal } from "../UI/Modal";
import {
  apiGetSubscriptionsForSale,
} from "../../utils/apiClient";
import type { apiSubscription } from "../../utils/apiClient";
import { BuySubscroptionCard } from "./BuySubscroptionCard";
import { RA_BOOST_PRODUCT_ID } from "../../consts/subscriptionProductIds";
import { SubscriptionPromoCodeDialog } from "../subscription-storefront/SubscriptionPromoCodeDialog";
import { createCabinetRaBoostPayment, hasZeroAttempt } from "../subscription-storefront/zeroCheckoutPayment";
import { checkoutSessionToken, checkoutTransportMatches, resolveCheckoutPhone } from "../subscription-storefront/zeroCheckoutSession";

interface BuySubscriptionProps {
  isOpen: boolean;
  onClose: () => void;
  phone: string;
  subscriptionId?: string;
}

export function BuySupscription({
  isOpen,
  onClose,
  phone,
  subscriptionId,
}: BuySubscriptionProps) {
  const [subscriptions, setSubscriptions] = useState<apiSubscription[] | null>(
    null,
  );
  const [selectedSub, setSelectedSub] = useState<apiSubscription | null>(null);
  const purchaseInFlight = useRef(false);
  const [purchaseError, setPurchaseError] = useState<string | null>(null);
  const [buying, setBuying] = useState(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [promoOpen, setPromoOpen] = useState(false);

  const fetchSubscriptions = useCallback(async () => {
    setLoading(true);
    try {
      const response = await apiGetSubscriptionsForSale();
      if (response.data) {
        setSubscriptions(response.data);
      }
    } catch (error) {
      console.error(error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen && !subscriptions) {
      void fetchSubscriptions();
    }
  }, [fetchSubscriptions, isOpen, subscriptions]);

  useEffect(() => {
    if (!isOpen) setPromoOpen(false);
  }, [isOpen]);

  const handleSelectSubscription = (sub: apiSubscription) => {
    setSelectedSub(sub);
  };

  const handleBuy = async (sub?: apiSubscription) => {
    const targetSub = sub ?? selectedSub;
    if (!targetSub || purchaseInFlight.current) return;
    if (subscriptionId && (targetSub.id !== subscriptionId || !subscriptions?.some(item => item.id === subscriptionId))) return;
    const isRaBoost = targetSub.id.trim().toLowerCase() === RA_BOOST_PRODUCT_ID;
    const session = isRaBoost ? checkoutSessionToken() : null;
    const currentBuyer = () => checkoutSessionToken() === session && checkoutTransportMatches(session);
    purchaseInFlight.current = true; setBuying(true); setPurchaseError(null);
    try {
      if (isRaBoost) {
        const buyerPhone = await resolveCheckoutPhone(session, true);
        const result = await createCabinetRaBoostPayment(
          buyerPhone,
          { priceMinor: targetSub.cost, activationDays: targetSub.activationDays },
          currentBuyer,
        );
        if (!currentBuyer()) return;
        if (result.status === "redirect") {
          window.location.assign(result.paymentUrl);
          return;
        }
        throw new Error(result.message);
      }
      const response = await buyCatalogOnce(targetSub.id, phone);
      if (response.data?.paymentUrl) {
        const url = new URL(response.data.paymentUrl);
        if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Некорректная ссылка на оплату');
        window.location.assign(url.href);
        return;
      }
      throw new Error(response.error?.message || 'Оплата не подтверждена. Проверьте её состояние перед повторной покупкой.');
    } catch (error) {
      if (!session || currentBuyer()) {
        setPurchaseError(error instanceof Error ? error.message : 'Не удалось начать оплату');
      }
    } finally {
      purchaseInFlight.current = false; setBuying(false);
    }
  };

  if (isOpen && promoOpen) {
    return <SubscriptionPromoCodeDialog mode="cabinet-ra-boost" title="РАбуста" onClose={() => setPromoOpen(false)} />;
  }

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Абонементы">
      {purchaseError && <p role="alert">{purchaseError}</p>}
      {loading ? (
        <p>Загрузка абонементов...</p>
      ) : subscriptions && subscriptions.length > 0 ? (
        <>
          <fieldset disabled={buying} style={{ border: 0, padding: 0 }}>
          <div className="subBuyContainer">
            {subscriptions.filter(sub => !subscriptionId || sub.id === subscriptionId).map((sub) => (
              <BuySubscroptionCard
                key={sub.id}
                handleSelectSubscription={handleSelectSubscription}
                onBuy={handleBuy}
                sub={sub}
                selectedSub={selectedSub}
                actionLabel={sub.id.trim().toLowerCase() === RA_BOOST_PRODUCT_ID && hasZeroAttempt('ra-boost')
                  ? 'Проверить сохранённый счёт' : undefined}
                onPromo={sub.id.trim().toLowerCase() === RA_BOOST_PRODUCT_ID && !hasZeroAttempt('ra-boost')
                  ? () => setPromoOpen(true) : undefined}
              />
            ))}
          </div>
          {subscriptionId && !subscriptions.some(sub => sub.id === subscriptionId) && <p>Подписка сейчас недоступна для покупки.</p>}
          </fieldset>
        </>
      ) : (
        <p>Нет доступных абонементов для покупки.</p>
      )}
    </Modal>
  );
}
