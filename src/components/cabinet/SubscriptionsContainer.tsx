import type { ResidencyDisplay } from "./residencyDisplay";
import type { SubscriptionResponse, Subscription } from "../../utils/apiClient";
import { SubscroptionCard } from "./SubscroptionCard";

interface SubscriptionsContainerProps {
  UserSubscriptions: SubscriptionResponse | null;
  listState: "loading" | "ready" | "error";
  onRetry: () => void;
  residencyDisplay: (sub: Subscription) => ResidencyDisplay | undefined;
  namesById: Record<string, string>;
  openSubInfo: (sub: Subscription, subName: string) => void;
}

const SUMMER_SUBSCRIPTION_URL = "https://padlhub.ru/ab_leto";

export function SubscriptionsContainer({
  UserSubscriptions,
  listState,
  onRetry,
  namesById,
  residencyDisplay,
  openSubInfo,
}: SubscriptionsContainerProps) {
  return (
    <div className="section">
      <div className="section-header">
        <span className="section-title">Абонементы и подписки</span>
      </div>

      {UserSubscriptions?.content.map((sub) => (
        <SubscroptionCard
          key={sub.subscriptionId}
          subscription={sub}
          display={residencyDisplay(sub)}
          resolvedName={namesById[sub.subscriptionId]}
          openSubInfo={openSubInfo}
        />
      ))}

      {listState === "error" && (
        <div className="section-body">
          <div role="status">Не удалось загрузить абонементы.</div>
          <button className="section-cta" type="button" onClick={onRetry}>Повторить</button>
        </div>
      )}
      {listState === "loading" && !UserSubscriptions?.content.length && (
        <div className="section-body" role="status">Загружаем абонементы…</div>
      )}
      {listState === "ready" && UserSubscriptions?.content.length === 0 && (
        <div style={{ padding: "16px", fontSize: 14, color: "var(--text-secondary)" }}>У вас пока нет абонементов</div>
      )}

      <a className="buy-btn" href={SUMMER_SUBSCRIPTION_URL}>
        Абонементы и подписки
      </a>
    </div>
  );
}
