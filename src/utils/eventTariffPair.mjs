// Also embedded in both Node-RED functions. Keep the selector self-contained.
// A visit may be free, but its base tariff must be an actual paid SERVICE.
// Return the original index so price, product and booking action stay together.
export function cheaperEventTariffIndex(rows, exerciseId, envelope = rows) {
  if (!Array.isArray(rows) || rows.length !== 2 || !exerciseId) return -1;

  // A last page need not be the entire catalog. Do not select from a partial
  // or competing list, even if the generic single-page reader accepted it.
  let page = envelope;
  const seen = new Set();
  while (page !== rows) {
    if (seen.has(page)) return -1;
    seen.add(page);
    if (!page || typeof page !== 'object' || Array.isArray(page)
      || [page.hasNext, page.hasMore].some(v => v !== undefined && v !== false)
      || [page.first, page.last].some(v => v !== undefined && v !== true)
      || [page.number, page.page].some(v => v !== undefined && v !== 0)
      || [page.total, page.totalCount, page.totalElements].some(v => v !== undefined && v !== 2)
      || (page.totalPages !== undefined && page.totalPages !== 1)) return -1;
    const lists = ['content', 'items', 'records', 'bookings', 'data', 'payload', 'result', 'results', 'products', 'tariffs', 'rows']
      .filter(key => page[key] != null);
    if (lists.length !== 1) return -1;
    page = page[lists[0]];
  }

  const ids = new Set();
  const prices = [];
  for (const product of rows) {
    if (!product || typeof product !== 'object' || Array.isArray(product)) return -1;
    const id = product.id ?? product.productId;
    const price = product.cost ?? product.price ?? product.amount;
    if (typeof id !== 'string' || !id || id !== id.trim() || ids.has(id.toLowerCase())
      || [product.id, product.productId].some(v => v !== undefined && v !== id)
      || [product.exerciseId, product.exercise?.id].some(v => v !== undefined && v !== exerciseId)
      || (product.productType ?? product.type) !== 'SERVICE'
      || [product.productType, product.type].some(v => v !== undefined && v !== 'SERVICE')
      || [product.currency, product.currencyCode].some(v => v != null && v !== 'RUB')
      || product.clientSubscriptionId != null || product.clientOneTimeId != null || product.clientId != null
      || product.discountPrice != null || (product.discountPercent != null && product.discountPercent !== 0)
      || !Number.isSafeInteger(price) || price <= 0 || price > 1_000_000
      || [product.cost, product.price, product.amount].some(v => v !== undefined && v !== price)
      || (product.trialCost !== undefined && (!Number.isSafeInteger(product.trialCost) || product.trialCost < 0))) return -1;
    ids.add(id.toLowerCase());
    prices.push(price);
  }
  if (prices[0] === prices[1]) return -1;
  return prices[0] < prices[1] ? 0 : 1;
}
