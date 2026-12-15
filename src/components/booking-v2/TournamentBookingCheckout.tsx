import { BookingMethodPicker } from "./BookingMethodPicker.tsx";
import { tournamentBookingMethods, type TournamentBookingInput, type TournamentProduct } from "./tournament.ts";

export interface TournamentBookingCheckoutProps extends TournamentBookingInput {
  loading?: boolean;
  error?: string | null;
  busy?: boolean;
  onConfirm: (product: TournamentProduct) => void;
}

/** Route-ready TOURNAMENT checkout. The host keeps completeVivaRegistration. */
export function TournamentBookingCheckout(props: TournamentBookingCheckoutProps) {
  const methods = tournamentBookingMethods(props);
  return <BookingMethodPicker
    route="tournament"
    methods={methods}
    loading={props.loading}
    error={props.error}
    busy={props.busy}
    emptyLabel="Нет доступных способов записи на турнир."
    onConfirm={(method) => {
      if (method.product) props.onConfirm(method.product);
    }}
  />;
}