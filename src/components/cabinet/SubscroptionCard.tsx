import { cabinetSubscriptionDisplay } from "./subscriptionDisplay";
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
  const display = cabinetSubscriptionDisplay(subscription, name);
  const statusTone = resolveSubscriptionStatusTone(name);
  const statusClassName = [
    "sub-status-badge",
    display.active ? "active" : "inactive",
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

      <span className={statusClassName} style={display.fromPurchase ? { color: "#166534" } : undefined}>
        {display.status}
      </span>
    </div>
  );
}
