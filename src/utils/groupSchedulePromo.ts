import type {
  TournamentVivaProduct,
  TournamentVivaTransactionPreview,
} from "./tournamentSignupApi";

export interface AppliedGroupSchedulePromo {
  code: string;
  exerciseId: string;
  clientId: string;
  previewsByProductId: Record<string, TournamentVivaTransactionPreview>;
}

export function normalizeGroupSchedulePromoCode(value: string): string {
  return value.trim().toLocaleUpperCase("ru-RU");
}

export function isGroupSchedulePromoProduct(product: TournamentVivaProduct): boolean {
  return product.source === "one-time";
}

export function isGroupSchedulePromoPreviewApplicable(
  preview: TournamentVivaTransactionPreview,
  tariffMinor?: number | null,
): boolean {
  if (tariffMinor !== undefined && (preview.sumMinor !== tariffMinor || !Number.isSafeInteger(preview.toPayMinor)
    || preview.toPayMinor < 0 || preview.discountMinor !== preview.sumMinor - preview.toPayMinor)) return false;
  return preview.discountMinor > 0 && preview.toPayMinor < preview.sumMinor;
}

export function getAppliedGroupSchedulePromoPreview(
  promo: AppliedGroupSchedulePromo | null,
  product: TournamentVivaProduct,
  context: { exerciseId: string; clientId: string | undefined },
): TournamentVivaTransactionPreview | null {
  if (!promo || !isGroupSchedulePromoProduct(product)
    || promo.exerciseId !== context.exerciseId || promo.clientId !== context.clientId) return null;
  return promo.previewsByProductId[product.id] ?? null;
}
