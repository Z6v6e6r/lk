export const RESIDENCY_CARRIER_PRODUCT_ID = "4037a3a3-e551-4f9a-a9db-1410e46b8635";

type ProviderRow = Record<string, unknown>;

function residencyRecord(value: unknown): ProviderRow {
  return value && typeof value === "object" && !Array.isArray(value) ? value as ProviderRow : {};
}

/** A hint for a server check. It neither establishes ownership nor grants a benefit. */
export function isResidencyCandidate(value: unknown): boolean {
  const row = residencyRecord(value);
  if (row.status !== "ACTIVE" && row.status !== "NEW") return false;
  if (row.holdUntil || row.frozenUntil || row.isFrozen === true) return false;

  const products = [row, row.subscription, row.clientSubscription, row.clientSub, row.raw]
    .map(residencyRecord)
    .flatMap(item => [
      item.productId, item.subscriptionProductId, item.templateId,
      ...[item.product, item.template].map(residencyRecord).flatMap(product => [product.id, product.uuid, product.productId]),
    ])
    .filter(id => id != null);
  if (products.length) return products.every(id => (
    typeof id === "string" && id.toLowerCase() === RESIDENCY_CARRIER_PRODUCT_ID
  ));

  const name = typeof row.name === "string" ? row.name.trim().toLowerCase() : "";
  if (name && !["абонемент", "резидентство", "резидентство падлхаб"].includes(name)) return false;
  if (row.hasTypeLimitation !== true || !Array.isArray(row.availableTypes)) return false;

  const types = row.availableTypes.map(type => String(residencyRecord(type).id)).sort().join(",");
  const directions = Array.isArray(row.availableDirections)
    ? row.availableDirections.map(direction => String(residencyRecord(direction).id)).join(",")
    : "";
  return (types === "2572,839" && row.hasDirectionLimitation === true && directions === "7291")
    || ((types === "2572" || types === "839") && row.hasDirectionLimitation === false && !directions);
}
