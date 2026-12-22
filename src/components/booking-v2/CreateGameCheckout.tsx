import { BookingMethodPicker } from "./BookingMethodPicker.tsx";
import { createGameMethods, type CreateGameInput, type CreateGameMethod } from "./create.ts";

export interface CreateGameCheckoutProps extends CreateGameInput {
  /** Host guard from the existing create wizard; never recomputed here. */
  canProceed: boolean;
  busy?: boolean;
  onConfirm: (method: CreateGameMethod) => void;
}

/** Route-ready CREATE checkout. The host dispatches the existing game handlers. */
export function CreateGameCheckout(props: CreateGameCheckoutProps) {
  const result = createGameMethods(props);
  return <BookingMethodPicker
    route="create"
    methods={result.methods}
    loading={result.loading}
    error={result.error}
    busy={props.busy}
    canConfirm={props.canProceed}
    emptyLabel="Стоимость участия ещё не подтверждена."
    confirmLabel="Перейти к оплате"
    onConfirm={(method) => {
      if (method.product) props.onConfirm(method.product);
    }}
  />;
}