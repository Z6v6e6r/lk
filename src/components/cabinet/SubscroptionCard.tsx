import { subscriptionView, type ResidencyDisplay } from "./residencyDisplay";
import type { Subscription } from "../../utils/apiClient";
import {
  resolveSubscriptionStatusTone,
  resolveSubscriptionUsageDisplay,
} from "../../utils/subscriptionValidity";

interface SubscroptionCardProps {
  subscription: Subscription;
  display?: ResidencyDisplay;
  resolvedName?: string;
  openSubInfo: (sub: Subscription, subName: string) => void;
}

export function SubscroptionCard({ subscription, display, resolvedName, openSubInfo }: SubscroptionCardProps) {
  const name = subscription.name?.trim() || resolvedName || "Абонемент";
  const view = subscriptionView(subscription, display);
  const statusTone = resolveSubscriptionStatusTone(name);
  const statusClassName = [
    "sub-status-badge",
    view.active ? "active" : display ? "" : "inactive",
    statusTone ? `sub-status-badge--${statusTone}` : "",
  ].filter(Boolean).join(" ");

  const usageDisplay = resolveSubscriptionUsageDisplay({
    subscriptionName: name,
    validityDate: view.expiration,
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

      <span className={statusClassName} aria-live="polite">
        {view.label}
      </span>
    </div>
  );
}
