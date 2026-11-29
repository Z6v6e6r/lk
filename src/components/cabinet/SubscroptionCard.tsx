import { useEffect, useState } from "react";
import { apiFetchSubscriptioName } from "../../utils/apiClient";
import type { Subscription } from "../../utils/apiClient";
import {
  resolveSubscriptionStatusTone,
  resolveSubscriptionUsageDisplay,
} from "../../utils/subscriptionValidity";

interface SubscroptionCardProps {
  subscription: Subscription;
  phone: string;
  openSubInfo: (sub: Subscription, subName: string) => void;
}

export function SubscroptionCard({ subscription, phone, openSubInfo }: SubscroptionCardProps) {
  const listName = subscription.name?.trim();
  const [resolvedName, setResolvedName] = useState<string>();

  useEffect(() => {
    if (listName) return;
    let active = true;
    void apiFetchSubscriptioName(subscription.subscriptionId, phone).then(
      (res) => {
        const name = res.data?.sertName?.trim();
        if (active && name) setResolvedName(name);
      },
      () => {},
    );
    return () => { active = false; };
  }, [listName, subscription.subscriptionId, phone]);

  const name = listName || resolvedName || "Абонемент";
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
