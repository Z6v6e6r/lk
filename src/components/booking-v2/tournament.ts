import type { TournamentVivaCheckout, TournamentVivaProduct } from "../../utils/tournamentSignupApi";
import { checkoutProductMethods } from "./checkoutMethods.ts";
import type { BookingLevelDecision, BookingMethod } from "./types.ts";

export type TournamentProduct = TournamentVivaProduct;

export interface TournamentBookingInput {
  /** Host-filtered checkout.clientSubscriptions. */
  ownedSubscriptions?: TournamentVivaProduct[];
  /** Host-filtered owned one-time products. */
  ownedOneTimes?: TournamentVivaProduct[];
  /** Host-filtered/build purchasable products (discount/promo products included). */
  purchasableProducts?: TournamentVivaProduct[];
  /** Legacy fallback: raw checkout when the host has not split the lists yet. */
  checkout?: Pick<TournamentVivaCheckout, "clientSubscriptions" | "oneTimes" | "subscriptions"> | null;
  /** Known LEVEL refusal from an existing server decision; unknown never blocks. */
  level?: Partial<BookingLevelDecision> | null;
}

export function tournamentBookingMethods(input: TournamentBookingInput): BookingMethod<TournamentProduct>[] {
  return checkoutProductMethods("tournament", input);
}