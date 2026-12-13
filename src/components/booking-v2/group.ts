import type { TournamentVivaCheckout, TournamentVivaProduct } from "../../utils/tournamentSignupApi";
import { checkoutProductMethods } from "./checkoutMethods.ts";
import type { BookingLevelDecision, BookingMethod } from "./types.ts";

export type GroupProduct = TournamentVivaProduct;

export interface GroupBookingInput {
  /** Host-filtered owned subscriptions (getGroupScheduleOwnedSubscriptions). */
  ownedSubscriptions?: TournamentVivaProduct[];
  /** Host-filtered owned one-time packs. */
  ownedOneTimes?: TournamentVivaProduct[];
  /** Host-filtered purchasable one-time/subscription products. */
  purchasableProducts?: TournamentVivaProduct[];
  /** Legacy fallback: raw checkout when the host has not split the lists yet. */
  checkout?: Pick<TournamentVivaCheckout, "clientSubscriptions" | "oneTimes" | "subscriptions"> | null;
  /** Known LEVEL refusal from an existing server decision; unknown never blocks. */
  level?: Partial<BookingLevelDecision> | null;
}

export function groupBookingMethods(input: GroupBookingInput): BookingMethod<GroupProduct>[] {
  return checkoutProductMethods("group", input);
}