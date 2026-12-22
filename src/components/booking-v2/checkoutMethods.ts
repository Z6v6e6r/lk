import type { TournamentVivaCheckout, TournamentVivaProduct } from "../../utils/tournamentSignupApi";
import { readProductAmountLabel, readProductAmountMinor } from "./money.ts";
import {
  normalizeLevelDecision,
  stableMethodKey,
  withLevel,
  type BookingLevelDecision,
  type BookingMethod,
  type BookingRoute,
} from "./types.ts";

type CheckoutProducts = Pick<TournamentVivaCheckout, "clientSubscriptions" | "oneTimes" | "subscriptions">;

export interface ProductMethodInput {
  /** Products already filtered by the host screen as owned/eligible subscriptions. */
  ownedSubscriptions?: TournamentVivaProduct[];
  /** Owned one-time products (for example an Energy visit pack). */
  ownedOneTimes?: TournamentVivaProduct[];
  /** Products already filtered/built by the host screen as purchasable. */
  purchasableProducts?: TournamentVivaProduct[];
  /** Legacy fallback for hosts that still pass the raw checkout. */
  checkout?: CheckoutProducts | null;
  level?: Partial<BookingLevelDecision> | null;
}

function visitsDescription(product: TournamentVivaProduct): string {
  if (product.source === "client-subscription") {
    return product.visitsTotal && product.visitsTotal > 0
      ? `Действующий абонемент · ${product.visitsTotal} посещений в пакете`
      : "Действующий абонемент";
  }
  if (product.source === "client-one-time" || product.source === "one-time") return "Разовое участие";
  return product.visitsTotal && product.visitsTotal > 0
    ? `Пакет · ${product.visitsTotal} посещений`
    : "Участие по продукту Viva";
}

function productMethod(
  route: BookingRoute,
  product: TournamentVivaProduct,
  kind: "one_time" | "subscription",
  level: BookingLevelDecision,
): BookingMethod<TournamentVivaProduct> {
  const isSubscription = kind === "subscription";
  const amountMinor = isSubscription ? 0 : readProductAmountMinor(product);
  const amountLabel = isSubscription ? "Включено в абонемент" : readProductAmountLabel(product);
  const amountKnown = isSubscription || amountMinor != null;
  const base: BookingMethod<TournamentVivaProduct> = {
    key: stableMethodKey([route, kind, product.source, product.id]),
    route,
    kind,
    title: product.name,
    description: visitsDescription(product),
    amountMinor,
    amountLabel,
    selectable: amountKnown,
    unavailableReason: amountKnown ? null : "Стоимость не подтверждена сервером.",
    product,
    level,
  };
  return withLevel(base, level);
}

function dedupe(methods: BookingMethod<TournamentVivaProduct>[]): BookingMethod<TournamentVivaProduct>[] {
  const seen = new Set<string>();
  return methods.filter(method => {
    if (seen.has(method.key)) return false;
    seen.add(method.key);
    return true;
  });
}

/**
 * Maps the existing Viva checkout payload, or the host screen's already
 * filtered product lists, into checkout methods. The order is deliberate:
 * owned subscriptions first, then owned one-time products, then purchasable
 * products. No product is invented or filtered by a locally recomputed discount.
 */
export function checkoutProductMethods(
  route: "group" | "tournament",
  input: ProductMethodInput,
): BookingMethod<TournamentVivaProduct>[] {
  const level = normalizeLevelDecision(input.level);
  const ownedSubscriptions = input.ownedSubscriptions
    ?? input.checkout?.clientSubscriptions
    ?? [];
  const ownedOneTimes = input.ownedOneTimes ?? [];
  const purchasableProducts = input.purchasableProducts
    ?? (input.checkout ? [...input.checkout.oneTimes, ...input.checkout.subscriptions] : []);
  const methods = [
    ...ownedSubscriptions.map(product => productMethod(route, product, "subscription", level)),
    ...ownedOneTimes.map(product => productMethod(route, product, "one_time", level)),
    ...purchasableProducts.map(product => productMethod(route, product, "one_time", level)),
  ];
  return dedupe(methods);
}

export function checkoutMethodsEmptyLabel(
  route: "group" | "tournament",
  methods: BookingMethod<TournamentVivaProduct>[],
): string | null {
  if (methods.length > 0) return null;
  return route === "group"
    ? "Нет доступных способов записи на тренировку."
    : "Нет доступных способов записи на турнир.";
}