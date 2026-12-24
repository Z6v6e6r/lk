/** Group-training formats with special subscription rules.
 *
 * PRO trainings use the normal managed subscription benefit for the RA-family
 * products configured in Viva (РА, РАбуста, РА пробная неделя). Expert trainings
 * keep a discount-only contour: a server-confirmed 50% RA/Academy discount, no
 * visit write-off and no free-first-event. The server mirrors both direction
 * detectors below.
 */
export const PRO_TRAINING_DIRECTION_IDS = [5502, 5503, 5504, 5505, 5506, 5507] as const;
export const EXPERT_TRAINING_DIRECTION_IDS = [7759, 7760] as const;

/** The only subscription products that may use the ordinary PRO benefit. */
export const PRO_TRAINING_SUBSCRIPTION_PRODUCT_IDS = [
  "b91e14d1-fe6e-4d0b-be39-3e45ad86b759", // РА
  "aa5f492e-17d1-4f02-be28-16dad1660f84", // РАбуста
  "d91d1ddb-6837-4c21-b28f-57da9dae6c26", // РА пробная неделя
] as const;

/**
 * "ПРО" must be a standalone token: "Профсоюзная", "пробная" and "просто" are
 * ordinary trainings in the same catalogue and must never match.
 */
const PRO_TRAINING_NAME_TOKEN = /(^|[^a-zа-яё0-9])про([^a-zа-яё0-9]|$)/i;
const EXPERT_TRAINING_NAME_TOKEN = /(^|[^a-zа-яё0-9])эксперт([^a-zа-яё0-9]|$)/i;

const isRecord = (value: unknown): value is Record<string, unknown> => (
  Boolean(value) && typeof value === "object" && !Array.isArray(value)
);

function readString(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function readNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  const text = readString(value);
  if (!text) return null;
  const parsed = Number(text.replace(",", "."));
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
}

/** True when a direction/type/training label carries the standalone "ПРО" token. */
export function isProTrainingName(value: unknown): boolean {
  const text = readString(value);
  return Boolean(text && PRO_TRAINING_NAME_TOKEN.test(text));
}

/** True when a direction/type/training label carries the standalone "Эксперт" token. */
export function isExpertTrainingName(value: unknown): boolean {
  const text = readString(value);
  return Boolean(text && EXPERT_TRAINING_NAME_TOKEN.test(text));
}

function readTrainingDirectionId(value: Record<string, unknown>): number | null {
  const rawDirection = value.direction ?? value.exerciseDirection;
  const direction = isRecord(rawDirection) ? rawDirection : null;
  return readNumber(direction
    ? (direction.id ?? direction.directionId)
    : rawDirection) ?? readNumber(value.directionId ?? value.exerciseDirectionId);
}

/** Match every product identity alias the server resolver may use for one instance. */
export function isProTrainingSubscriptionProduct(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0 && value.every(isProTrainingSubscriptionProduct);
  if (typeof value === "string") {
    return (PRO_TRAINING_SUBSCRIPTION_PRODUCT_IDS as readonly string[]).includes(value.trim().toLowerCase());
  }
  if (!isRecord(value)) return false;
  const raw = isRecord(value.raw) ? value.raw : {};
  const product = isRecord(value.product) ? value.product : {};
  const rawProduct = isRecord(raw.product) ? raw.product : {};
  const subscription = isRecord(value.subscription) ? value.subscription : {};
  const identity = isRecord(value.lk1ProductIdentity) ? value.lk1ProductIdentity : {};
  const identitySubscription = isRecord(identity.subscription) ? identity.subscription : {};
  const template = isRecord(value.template) ? value.template : {};
  const rawTemplate = isRecord(raw.template) ? raw.template : {};
  const clientSubscription = isRecord(value.clientSubscription) ? value.clientSubscription : {};
  const clientSub = isRecord(value.clientSub) ? value.clientSub : {};
  const ids = [
    value.productId, value.subscriptionProductId, value.templateId, template.id,
    product.id, product.uuid, product.productId,
    raw.productId, raw.templateId, rawTemplate.id,
    rawProduct.id, rawProduct.uuid, rawProduct.productId,
    subscription.productId, subscription.subscriptionProductId,
    identity.productId, identitySubscription.productId,
    clientSubscription.productId, clientSubscription.subscriptionProductId,
    clientSub.productId, clientSub.subscriptionProductId,
  ].map(readString).filter((id): id is string => Boolean(id));
  if (ids.length === 0) return false;
  const allowed = PRO_TRAINING_SUBSCRIPTION_PRODUCT_IDS as readonly string[];
  return ids.every(id => allowed.includes(id.toLowerCase()));
}

/**
 * True for a PRO training, accepting either a normalized
 * `GroupTrainingSummary` or the raw Viva exercise record. The id is read through the
 * same aliases the server's `resolveCategory` accepts, including a scalar `direction`,
 * so the category and the PRO verdict never disagree about which direction this is.
 */
export function isProTraining(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const rawDirection = value.direction ?? value.exerciseDirection;
  const direction = isRecord(rawDirection) ? rawDirection : null;
  const directionId = readTrainingDirectionId(value);
  if (directionId !== null && (PRO_TRAINING_DIRECTION_IDS as readonly number[]).includes(directionId)) {
    return true;
  }
  return [
    direction?.name,
    direction?.title,
    value.directionName,
    value.title,
    value.name,
  ].some(candidate => isProTrainingName(candidate));
}

/** True for an Expert training, accepting the normalized summary or the raw Viva record. */
export function isExpertTraining(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const rawDirection = value.direction ?? value.exerciseDirection;
  const direction = isRecord(rawDirection) ? rawDirection : null;
  const directionId = readTrainingDirectionId(value);
  if (directionId !== null && (EXPERT_TRAINING_DIRECTION_IDS as readonly number[]).includes(directionId)) {
    return true;
  }
  return [
    direction?.name,
    direction?.title,
    value.directionName,
    value.title,
    value.name,
  ].some(candidate => isExpertTrainingName(candidate));
}
