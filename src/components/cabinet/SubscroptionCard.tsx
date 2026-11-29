import type { Subscription } from "../../utils/apiClient";
import {
  resolveSubscriptionStatusTone,
  resolveSubscriptionUsageDisplay,
} from "../../utils/subscriptionValidity";

interface SubscroptionCardProps {
  subscription: Subscription;
  resolvedName?: string;
  openSubInfo: (sub: Subscription, subName: string) => void;
}

export function SubscroptionCard({ subscription, resolvedName, openSubInfo }: SubscroptionCardProps) {
  const name = subscription.name?.trim() || resolvedName || "Абонемент";
  const isActive = subscription.status === "ACTIVE";
  const statusLabel = isActive ? "Активен" : subscription.activationDate == null ? "Не активирован" : "Истёк";
  const statusTone = resolveSubscriptionStatusTone(name);
  const statusClassName = [
    "sub-status-badge",
    isActive ? "active" : "inactive",
    statusTone ? `sub-status-badge--${statusTone}` : "",
  ].filter(Boolean).join(" ");

  const usageDisplay = resolveSubscriptionUsageDisplay({
    subscriptionName: name,
    validityDate: subscription.expirationDate,
    visitsLeft: subscription.visitsLeft,
    showTennisVisits: true,
  });

  return (
    <div className="sub-card" onClick={() => openSubInfo(subscription, name)}>
      <div className="sub-card-header">
        <span className="sub-card-name">■ {name}</span>
        {usageDisplay && (
          <span className="sub-validity-badge">{usageDisplay.label}</span>
        )}
      </div>

      <span className={statusClassName}>
        {statusLabel}
      </span>
    </div>
  );
}
