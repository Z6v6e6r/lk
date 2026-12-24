// Group-training formats with special subscription rules.
//
// PRO trainings use the normal managed subscription benefit, but only for the
// three RA-family products configured for the format: РА, РАбуста and РА пробная
// неделя. Energy 5/25 keeps its existing visit-pack path.
//
// Expert trainings are discount-only: managed RA/Academy rules (including promo
// variants and РАбуста) may grant exactly 50%, never a visit write-off or the
// first-free-event benefit. Other plans stay unavailable.
//
// Embedded in booking and preview from this single source.
export const PRO_TRAINING_DIRECTION_IDS = Object.freeze([5502, 5503, 5504, 5505, 5506, 5507]);
export const EXPERT_TRAINING_DIRECTION_IDS = Object.freeze([7759, 7760]);

const PRO_TRAINING_SUBSCRIPTION_PRODUCT_IDS = Object.freeze([
  "b91e14d1-fe6e-4d0b-be39-3e45ad86b759", // РА
  "aa5f492e-17d1-4f02-be28-16dad1660f84", // РАбуста
  "d91d1ddb-6837-4c21-b28f-57da9dae6c26", // РА пробная неделя
]);

const EXPERT_TRAINING_DISCOUNT_PRODUCT_IDS = Object.freeze([
  "b91e14d1-fe6e-4d0b-be39-3e45ad86b759", // RA
  "3b4806f1-6f9a-46df-a7d7-45075b4e7274", // promo RA
  "aa5f492e-17d1-4f02-be28-16dad1660f84", // RA Boost — the same terms as RA
  "9eb8a7a4-c195-492a-95e4-3fb82899ac10", // Academy
  "6bda152b-0a9c-4308-82d0-3cd4e6aa680d", // promo Academy
]);
export function isExpertTrainingDiscountRule(rule) {
  return rule !== null && typeof rule === "object"
    && typeof rule.productId === "string"
    && EXPERT_TRAINING_DISCOUNT_PRODUCT_IDS.includes(rule.productId.toLowerCase())
    && rule.groupTrainingDiscountPercent === 50;
}

/** True when the selected subscription product may use the normal PRO visit path. */
export function isProTrainingSubscriptionProduct(value) {
  if (Array.isArray(value)) return value.length > 0 && value.every(isProTrainingSubscriptionProduct);
  if (typeof value === "string") {
    return PRO_TRAINING_SUBSCRIPTION_PRODUCT_IDS.includes(value.trim().toLowerCase());
  }
  if (!proTrainingIsRecord(value)) return false;
  const raw = proTrainingIsRecord(value.raw) ? value.raw : {};
  const product = proTrainingIsRecord(value.product) ? value.product : {};
  const rawProduct = proTrainingIsRecord(raw.product) ? raw.product : {};
  const subscription = proTrainingIsRecord(value.subscription) ? value.subscription : {};
  const identity = proTrainingIsRecord(value.lk1ProductIdentity) ? value.lk1ProductIdentity : {};
  const identitySubscription = proTrainingIsRecord(identity.subscription) ? identity.subscription : {};
  const template = proTrainingIsRecord(value.template) ? value.template : {};
  const rawTemplate = proTrainingIsRecord(raw.template) ? raw.template : {};
  const clientSubscription = proTrainingIsRecord(value.clientSubscription) ? value.clientSubscription : {};
  const clientSub = proTrainingIsRecord(value.clientSub) ? value.clientSub : {};
  const ids = [
    value.productId,
    value.subscriptionProductId,
    value.templateId,
    template.id,
    product.id,
    product.uuid,
    product.productId,
    raw.productId,
    raw.templateId,
    rawTemplate.id,
    rawProduct.id,
    rawProduct.uuid,
    rawProduct.productId,
    subscription.productId,
    subscription.subscriptionProductId,
    identity.productId,
    identitySubscription.productId,
    clientSubscription.productId,
    clientSubscription.subscriptionProductId,
    clientSub.productId,
    clientSub.subscriptionProductId,
  ].map((candidate) => proTrainingStr(candidate)?.toLowerCase()).filter(Boolean);
  return ids.length > 0 && ids.every((id) => PRO_TRAINING_SUBSCRIPTION_PRODUCT_IDS.includes(id));
}

// "ПРО" must be a standalone token: "Профсоюзная", "пробная" and "просто" are ordinary
// directions in the same catalogue and must never match.
const PRO_TRAINING_NAME_TOKEN = /(^|[^a-zа-яё0-9])про([^a-zа-яё0-9]|$)/i;
const EXPERT_TRAINING_NAME_TOKEN = /(^|[^a-zа-яё0-9])эксперт([^a-zа-яё0-9]|$)/i;
const PRO_TRAINING_ENERGY_PRODUCT_IDS = new Set([
  "dfa72adf-233b-4285-8d69-e5eab4234fbe",
  // The live subscription-media flow carries this Energy 25 catalog id alongside
  // the exact product name; keep the name fallback for providers that omit product ids.
  "9fb759fd-f70c-4395-84e7-57716df97e14",
]);

const proTrainingIsRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const proTrainingStr = (value) => {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
};

const proTrainingNum = (value) => {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  const text = proTrainingStr(value);
  if (!text) return null;
  const parsed = Number(text.replace(",", "."));
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
};

/** True when a direction/type/training label carries the standalone "ПРО" token. */
export function isProTrainingName(value) {
  const text = proTrainingStr(value);
  return Boolean(text && PRO_TRAINING_NAME_TOKEN.test(text));
}

/** True when a direction/type/training label carries the standalone "Эксперт" token. */
export function isExpertTrainingName(value) {
  const text = proTrainingStr(value);
  return Boolean(text && EXPERT_TRAINING_NAME_TOKEN.test(text));
}

/**
 * True for a PRO training. Accepts the server-resolved Viva exercise record; the
 * direction id is authoritative, the name token is the fallback for a direction
 * created after this list was reviewed.
 *
 * The id is read through the same aliases `resolveCategory` accepts, including a
 * scalar `direction` (Viva sometimes carries the bare direction id there), so the
 * category and the PRO verdict can never disagree about which direction this is.
 */
export function isProTrainingExercise(value) {
  if (!proTrainingIsRecord(value)) return false;
  const rawDirection = value.direction ?? value.exerciseDirection;
  const direction = proTrainingIsRecord(rawDirection) ? rawDirection : null;
  const directionId = proTrainingNum(direction
    ? (direction.id ?? direction.directionId)
    : rawDirection) ?? proTrainingNum(value.directionId ?? value.exerciseDirectionId);
  if (directionId !== null && PRO_TRAINING_DIRECTION_IDS.includes(directionId)) return true;
  return [
    direction?.name,
    direction?.title,
    value.directionName,
    value.title,
    value.name,
  ].some((candidate) => isProTrainingName(candidate));
}

/** True for an Expert training, by direction id or by the standalone name token. */
export function isExpertTrainingExercise(value) {
  if (!proTrainingIsRecord(value)) return false;
  const rawDirection = value.direction ?? value.exerciseDirection;
  const direction = proTrainingIsRecord(rawDirection) ? rawDirection : null;
  const directionId = proTrainingNum(direction
    ? (direction.id ?? direction.directionId)
    : rawDirection) ?? proTrainingNum(value.directionId ?? value.exerciseDirectionId);
  if (directionId !== null && EXPERT_TRAINING_DIRECTION_IDS.includes(directionId)) return true;
  return [
    direction?.name,
    direction?.title,
    value.directionName,
    value.title,
    value.name,
  ].some((candidate) => isExpertTrainingName(candidate));
}

// Energy visit packs are the only subscription-like product that may consume a
// visit for a PRO group training. Keep the match narrow: RA, Academy, Friendship,
// and arbitrary products that merely contain an energy marker must remain blocked.
export function isProTrainingEnergyPack(value) {
  if (!proTrainingIsRecord(value)) return false;
  const visitRecords = [
    value,
    value.raw,
    value.product,
    proTrainingIsRecord(value.raw) ? value.raw.product : null,
    value.subscription,
    value.clientSubscription,
    value.clientSub,
    value.subscriptionProduct,
    value.clientSubscriptionProduct,
  ].filter(proTrainingIsRecord);
  const visitValues = visitRecords.flatMap((record) => [
    record.visitsLeft,
    record.visitsRemaining,
    record.remainingVisits,
    record.availableVisits,
    record.balance,
    record.left,
  ]).filter((candidate) => candidate !== null && candidate !== undefined);
  if (visitValues.length > 0 && visitValues.some((candidate) => {
    const numericVisits = Number(candidate);
    return !Number.isFinite(numericVisits) || numericVisits <= 0;
  })) {
    return false;
  }
  const productIds = [
    value.productId,
    value.subscriptionProductId,
    value.templateId,
    proTrainingIsRecord(value.product) ? value.product.id : null,
    proTrainingIsRecord(value.product) ? value.product.uuid : null,
    proTrainingIsRecord(value.product) ? value.product.productId : null,
    proTrainingIsRecord(value.subscription) ? value.subscription.productId : null,
    proTrainingIsRecord(value.subscription) ? value.subscription.subscriptionProductId : null,
    proTrainingIsRecord(value.raw) && proTrainingIsRecord(value.raw.product) ? value.raw.product.id : null,
    proTrainingIsRecord(value.raw) && proTrainingIsRecord(value.raw.product) ? value.raw.product.uuid : null,
    proTrainingIsRecord(value.raw) && proTrainingIsRecord(value.raw.product) ? value.raw.product.productId : null,
    proTrainingIsRecord(value.clientSubscription) ? value.clientSubscription.productId : null,
    proTrainingIsRecord(value.clientSubscription) ? value.clientSubscription.subscriptionProductId : null,
    proTrainingIsRecord(value.clientSub) ? value.clientSub.productId : null,
    proTrainingIsRecord(value.clientSub) ? value.clientSub.subscriptionProductId : null,
  ]
    .map((candidate) => proTrainingStr(candidate)?.toLocaleLowerCase("en-US"))
    .filter(Boolean);
  if (productIds.length > 0) return productIds.every((id) => PRO_TRAINING_ENERGY_PRODUCT_IDS.has(id));
  const candidates = [
    value.subscriptionName,
    value.productName,
    value.name,
    value.title,
    proTrainingIsRecord(value.subscription) ? value.subscription.name : null,
    proTrainingIsRecord(value.product) ? value.product.name : null,
    proTrainingIsRecord(value.clientSubscription) ? value.clientSubscription.name : null,
    proTrainingIsRecord(value.clientSub) ? value.clientSub.name : null,
  ];
  return candidates.some((candidate) => {
    const normalized = proTrainingStr(candidate)
      ?.toLocaleLowerCase("ru-RU")
      .replace(/[^a-zа-яё0-9]+/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    return /^(энергия|energy) (5|25)(?: |$)/.test(normalized || "");
  });
}
