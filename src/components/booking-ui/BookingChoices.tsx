import { useId, useState, type ComponentProps, type ReactElement } from "react";

type Action = ReactElement<ComponentProps<"button">, "button">;

// The host owns the quote, disabled state and final action. Never derive an amount
// from product type. The parent keys the picker by target, holder and current terms.
export function BookingChoices({ enabled, title, children }: {
  enabled: boolean;
  title: string;
  children: Action[];
}) {
  const name = useId();
  const [choice, setChoice] = useState<string | null>(null);
  if (!enabled || !children.length) return <>{children}</>;
  const keys = children.map(button => button.key);
  if (keys.includes(null) || new Set(keys).size !== keys.length) return <>{children}</>;

  const selected = children.find(button => button.key === choice && !button.props.disabled);
  return (
    <fieldset className="lk-booking-choices">
      <legend>{title}</legend>
      {children.map((button, index) => {
        const id = `${name}-${index}`;
        return (
          <div className={`lk-booking-option ${button === selected ? "is-selected" : ""}`} key={button.key}>
            <input id={id} type="radio" name={name} disabled={button.props.disabled}
              checked={button === selected} onChange={() => setChoice(button.key)} />
            <label htmlFor={id} className={button.props.className}>{button.props.children}</label>
          </div>
        );
      })}
      <button className="lk-booking-confirm" type="button" disabled={!selected}
        onClick={event => {
          if (!selected) return;
          setChoice(null);
          selected.props.onClick?.(event);
        }}>
        Подтвердить запись
      </button>
    </fieldset>
  );
}
