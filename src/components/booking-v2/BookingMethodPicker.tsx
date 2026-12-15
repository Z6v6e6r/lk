import { useEffect, useId, useRef, useState } from "react";
import { formatRubles, selectedBookingMethod } from "./money.ts";
import { methodSignature, type BookingMethod, type BookingRoute } from "./types.ts";
import "./booking-v2.css";

export interface BookingMethodPickerProps<TProduct> {
  route: BookingRoute;
  methods: BookingMethod<TProduct>[];
  loading?: boolean;
  error?: string | null;
  busy?: boolean;
  emptyLabel?: string;
  confirmLabel?: string;
  /** Host guard (auth, LEVEL, capacity); the picker never derives it itself. */
  canConfirm?: boolean;
  onConfirm: (method: BookingMethod<TProduct>) => void;
}

function routeTitle(route: BookingRoute): string {
  if (route === "create") return "Способ оплаты игры";
  if (route === "join") return "Запись на игру";
  if (route === "group") return "Способ записи на тренировку";
  return "Способ записи на турнир";
}

function defaultConfirmLabel(route: BookingRoute): string {
  if (route === "join") return "Продолжить запись";
  if (route === "create") return "Перейти к оплате";
  return "Записаться";
}

export function BookingMethodPicker<TProduct>(props: BookingMethodPickerProps<TProduct>) {
  const groupId = useId();
  const signature = methodSignature(props.methods);
  const firstSelectable = props.methods.find(method => method.selectable)?.key ?? null;
  const [selectedKey, setSelectedKey] = useState<string | null>(firstSelectable);
  const inFlight = useRef(false);

  useEffect(() => {
    setSelectedKey(current => {
      const currentMethod = props.methods.find(method => method.key === current);
      return currentMethod?.selectable ? current : firstSelectable;
    });
  }, [signature, firstSelectable, props.methods]);

  const selected = selectedBookingMethod(props.methods, selectedKey);
  const locked = Boolean(props.busy) || props.loading === true;
  const canConfirm = props.canConfirm !== false;
  const confirm = () => {
    if (inFlight.current || locked || !canConfirm || !selected) return;
    inFlight.current = true;
    setTimeout(() => { inFlight.current = false; }, 0);
    props.onConfirm(selected);
  };

  return <section className="booking-v2" data-booking-v2-route={props.route} aria-busy={Boolean(props.loading || props.busy)}>
    <h2>{routeTitle(props.route)}</h2>
    {props.loading && props.methods.length === 0 && (
      <p className="booking-v2-status" role="status">Проверяем доступные способы записи…</p>
    )}
    {props.error && <p className="booking-v2-error" role="alert">{props.error}</p>}
    {!props.loading && props.methods.length === 0 && (
      <p className="booking-v2-empty">{props.emptyLabel || "Нет доступных способов записи."}</p>
    )}
    {props.methods.length > 0 && (
      <fieldset className="booking-v2-options" disabled={locked}>
        <legend className="booking-v2-sr-only">Способ записи</legend>
        {props.methods.map(method => {
          const checked = selected?.key === method.key;
          return (
            <label
              key={method.key}
              className={`booking-v2-option${checked ? " is-selected" : ""}${method.selectable ? "" : " is-unavailable"}`}
            >
              <input
                type="radio"
                name={`${groupId}-method`}
                value={method.key}
                checked={checked}
                disabled={!method.selectable}
                onChange={() => setSelectedKey(method.key)}
              />
              <span className="booking-v2-option-copy">
                <strong>{method.title}</strong>
                <span>{method.description}</span>
                {!method.selectable && method.unavailableReason && (
                  <span className="booking-v2-reason">{method.unavailableReason}</span>
                )}
              </span>
              <span className="booking-v2-option-value">
                {method.amountLabel || formatRubles(method.amountMinor) || "Стоимость уточняется"}
              </span>
            </label>
          );
        })}
      </fieldset>
    )}
    <button
      type="button"
      className="booking-v2-confirm"
      disabled={!selected || locked || !canConfirm}
      onClick={confirm}
    >
      {props.busy ? "Готовим запись…" : props.confirmLabel || defaultConfirmLabel(props.route)}
    </button>
    <p className="booking-v2-footnote">
      Цена и доступность приходят с сервера. Скидки и уровень не пересчитываются на экране.
    </p>
  </section>;
}