const record = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const supportedCurrency = value => value == null || value === "RUB";

export function readResidencyCourtPriceRubles(raw, serviceId, scopedCurrency) {
  if (!record(raw)) return null;
  const envelopes = ["data", "payload", "result", "pricing"].filter(key => Object.hasOwn(raw, key));
  if (envelopes.length > 1) return null;
  const data = envelopes.length ? raw[envelopes[0]] : raw;
  const row = record(data) ? data[serviceId] : null;
  if (!record(row) || [raw.currency, data.currency, row.currency].some(value => !supportedCurrency(value))
    || [row.to, row.valueTo, row.appliedValueTo, row.appliedAmountTo].some(value => value != null)) return null;
  const values = ["appliedValueFrom", "appliedValue", "appliedAmount", "price", "cost", "amount", "fullPrice",
    "total", "value", "finalPrice", "from", "valueFrom"].map(key => row[key]).filter(value => value != null);
  const [rubles] = values;
  if (typeof rubles !== "number" || !Number.isFinite(rubles) || rubles <= 0
    || Number(rubles.toFixed(2)) !== rubles || !values.every(value => value === rubles)) return null;
  if (row.currency == null || Object.hasOwn(row, "calculation")) {
    // The tenant-scoped Viva price endpoint returns this fixed-price shape without a currency field.
    const calculations = row.calculation;
    const calculation = record(calculations) && calculations[serviceId];
    const base = calculation?.basePrice;
    if ((row.currency == null && scopedCurrency !== "RUB") || row.from !== rubles
      || !record(base) || Object.keys(calculations).join(",") !== serviceId
      || !supportedCurrency(calculation.currency) || !supportedCurrency(base.currency)
      || base.valueFrom !== rubles || base.valueTo != null
      || (calculation.impacts != null && (!Array.isArray(calculation.impacts) || calculation.impacts.length))
      || (base.applied != null && (!Array.isArray(base.applied)
        || !base.applied.every(item => record(item) && item.valueFrom === rubles && item.valueTo == null
          && supportedCurrency(item.currency))))) return null;
  }
  return rubles;
}
