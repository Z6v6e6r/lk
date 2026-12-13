import type { BookingMethod } from "./types.ts";

export function asMinor(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  if (!Number.isSafeInteger(rounded) || rounded < 0) return null;
  return rounded;
}

export function formatRubles(minor: number | null): string | null {
  if (minor == null) return null;
  return `${new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(minor / 100)} ₽`;
}

export function readProductAmountMinor(product: { cost?: number | null; priceLabel?: string | null }): number | null {
  return asMinor(product.cost);
}

export function readProductAmountLabel(product: { cost?: number | null; priceLabel?: string | null }): string | null {
  const label = typeof product.priceLabel === "string" ? product.priceLabel.trim() : "";
  if (label) return label;
  return formatRubles(readProductAmountMinor(product));
}

export function selectedBookingMethod<TProduct>(
  methods: BookingMethod<TProduct>[],
  selectedKey: string | null,
): BookingMethod<TProduct> | null {
  if (!selectedKey) return null;
  const method = methods.find(item => item.key === selectedKey);
  return method?.selectable ? method : null;
}