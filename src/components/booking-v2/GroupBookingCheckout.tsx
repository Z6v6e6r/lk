import { BookingMethodPicker } from "./BookingMethodPicker.tsx";
import { groupBookingMethods, type GroupBookingInput, type GroupProduct } from "./group.ts";

export interface GroupBookingCheckoutProps extends GroupBookingInput {
  loading?: boolean;
  error?: string | null;
  busy?: boolean;
  onConfirm: (product: GroupProduct) => void;
}

/** Route-ready GROUP checkout. The host keeps the existing completeRegistration handler. */
export function GroupBookingCheckout(props: GroupBookingCheckoutProps) {
  const methods = groupBookingMethods(props);
  return <BookingMethodPicker
    route="group"
    methods={methods}
    loading={props.loading}
    error={props.error}
    busy={props.busy}
    emptyLabel="Нет доступных способов записи на тренировку."
    onConfirm={(method) => {
      if (method.product) props.onConfirm(method.product);
    }}
  />;
}