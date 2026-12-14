import { FRIENDSHIP_TWO_HOURS_PRODUCT_ID, parseFriendshipTwoHoursProduct, productScopeCovers,
  readSubHabProductPrice } from '../subscription-storefront/catalog.ts';
import type { ServiceKind, SubscriptionPlan } from './paymentMatrix';
export type SubscriptionOffer = { id: string; name: string; plan: SubscriptionPlan; price: number; services: readonly ServiceKind[]; available: boolean };

export type FriendsDirection = 5278 | 5280;

function matchesIds(values: unknown[], expected: number) {
  const ids = values.filter(value => value != null);
  return ids.length > 0 && ids.every(value => value === expected || value === String(expected));
}

function nestedIds(value: unknown, ...keys: string[]) {
  if (value == null) return [];
  if (typeof value !== 'object' || Array.isArray(value)) return [value];
  const row = value as Record<string, unknown>;
  return [row.id, ...keys.map(key => row[key])];
}

// Only the checkout's Viva exercise can select a Friends format. A public
// title or the tournament listing alone cannot extend the plan's scope.
export function friendsTournamentDirection(checkout: { exercise: Record<string, unknown>; verifiedExerciseId?: string } | null | undefined,
  eventKey: string): FriendsDirection | undefined {
  if (!eventKey || checkout?.verifiedExerciseId !== eventKey || checkout.exercise.id !== eventKey) return undefined;
  const { exercise } = checkout;
  const directions = [exercise.directionId, exercise.vivaDirectionId, ...nestedIds(exercise.direction, 'directionId')];
  const types = [exercise.typeId, exercise.exerciseTypeId, exercise.vivaExerciseTypeId,
    ...nestedIds(exercise.type, 'typeId', 'exerciseTypeId'), ...nestedIds(exercise.exerciseType, 'typeId', 'exerciseTypeId'),
    ...nestedIds(exercise.category, 'typeId', 'exerciseTypeId')];
  if (matchesIds(directions, 5278) && matchesIds(types, 839)) return 5278;
  if (matchesIds(directions, 5280) && matchesIds(types, 1013)) return 5280;
  return undefined;
}

export function twoHourOfferPrice(payload: unknown, direction?: FriendsDirection): number | null {
  const price = parseFriendshipTwoHoursProduct(payload);
  if (price == null || price !== readSubHabProductPrice(payload, FRIENDSHIP_TWO_HOURS_PRODUCT_ID, 30)) return null;
  const row = payload as Record<string, unknown>;
  if ([row.currency, row.currencyCode].some(value => value != null && value !== 'RUB')) return null;
  if (direction && row.visits !== 30) return null;
  if (direction === 5280 && (!productScopeCovers(row.hasDirectionLimitation, row.availableDirections, [5280])
    || !productScopeCovers(row.hasTypeLimitation, row.availableTypes, [1013]))) return null;
  return price;
}
