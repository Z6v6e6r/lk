import { subscriptionView, type ResidencyDisplay } from "./residencyDisplay";
import React from "react";
import { Modal } from "../UI/Modal";
import type {
  Subscription,
  SubscriptionAvailableStudios,
  SubscriptionAvailableTypes,
} from "../../utils/apiClient";
import { resolveSubscriptionUsageDisplay } from "../../utils/subscriptionValidity";

interface SubscriptionInformationProps {
  isOpen: boolean;
  onClose: () => void;
  sub: Subscription | null;
  display?: ResidencyDisplay;
  retryPaymentCheck?: () => void;
  subName: string;
}

export const SubscriptionInformation: React.FC<
  SubscriptionInformationProps
> = ({ isOpen, onClose, sub, display, retryPaymentCheck, subName }) => {
  const formatDate = (dateString: string | null, timeZone?: string): string | null => {
    if (!dateString) return null;
    try {
      const date = new Date(dateString);
      return date.toLocaleDateString("ru-RU", {
        timeZone,
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return null;
    }
  };

  if (!sub) {
    return (
      <Modal isOpen={isOpen} onClose={onClose} title={subName}>
        <div className="errorMessage">Информация об абонементе недоступна</div>
      </Modal>
    );
  }

  const view = subscriptionView(sub, display);
  const usage = resolveSubscriptionUsageDisplay({
    subscriptionName: subName || sub.name,
    validityDate: view.expiration,
    visitsLeft: sub.visitsLeft,
    showTennisVisits: true,
  });

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={subName}>
      <div className="modalContent">
        <div className="infoCard">
          <div className="infoRow">
            <span className="label">Статус: </span>
            <span
              style={{
                color: view.active ? "#28a745" : display ? "var(--text-secondary)" : "#dc3545",
              }}
              className="status"
            >
              {display?.state === "unknown" ? "Не подтверждён" : view.label}
            </span>
          </div>

          {display?.state === "unknown" && retryPaymentCheck && (
            <button type="button" className="section-cta" onClick={retryPaymentCheck}>Проверить ещё раз</button>
          )}
          {usage && (
            <div className="infoRow">
              <span className="label">
                {usage.kind === "visits" ? "Осталось:" : "Срок действия: "}
              </span>
              <span className="expirationInfo">
                {usage.label}
              </span>
            </div>
          )}
        </div>

        <div className="datesGrid">
          <div className="dateCard">
            <div className="dateLabel">Дата покупки</div>
            <div className="dateValue">
              {formatDate(sub.purchaseDate) || "—"}
            </div>
          </div>

          <div className="dateCard">
            <div className='dateLabel'>{display ? "Действует с" : "Дата активации"}</div>
            <div className="dateValue">
              {formatDate(view.activation, display ? "Europe/Moscow" : undefined) || (display ? "—" : "Не активирован")}
            </div>
          </div>
        </div>

        {sub.hasStudioLimitation && sub.availableStudios?.length > 0 && (
          <div>
            <h4 className="sectionTitle">
              Доступные станции ({sub.availableStudios.length})
            </h4>
            <div className="chipsContainer">
              {sub.availableStudios.map(
                (studio: SubscriptionAvailableStudios) => (
                  <span key={studio.id} className="chip">
                    {studio.name}
                  </span>
                ),
              )}
            </div>
          </div>
        )}

        {display ? (
          <div>
            <h4 className="sectionTitle">Скидки Резидентства</h4>
            <p>30% на свою долю игры, 50% на групповые тренировки и турниры, включая особые.</p>
            <p>Доступность скидки зависит от направления и даты. Проверьте цену при записи. При оплате всего корта скидка не действует.</p>
          </div>
        ) : sub.hasTypeLimitation && sub.availableTypes?.length > 0 && (
          <div>
            <h4 className="sectionTitle">
              Доступные услуги ({sub.availableTypes.length})
            </h4>
            <div className="chipsContainer">
              {sub.availableTypes.map((type: SubscriptionAvailableTypes) => (
                <span key={type.id} className="chip">
                  {type.name} 
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};
