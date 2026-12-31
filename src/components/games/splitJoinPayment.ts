import type { PadelGameRecord } from "../../utils/apiClient";

export const JOIN_CHANGED = "Условия игры изменились. Обновите карточку и проверьте стоимость.";

function joinTerms(game: PadelGameRecord) {
  const { booking, settings, metadata } = game;
  const raw = metadata?.splitPayment;
  const split = raw && typeof raw === "object" ? raw as Record<string, unknown> : null;
  return JSON.stringify([
    game.gameAccessV1, settings?.isPrivate === true,
    settings?.payMode, settings?.minRating, settings?.maxRating, game.invite?.maxPlayers,
    booking?.date, booking?.timeFrom, booking?.timeTo, booking?.durationMinutes, booking?.studioId,
    booking?.roomId, booking?.vivaExerciseId, booking?.exerciseId, split?.exerciseId, split?.vivaExerciseId,
    split?.enabled, split?.shareCount, split?.shareAmount, split?.baseShareAmount, split?.oneTimeBaseAmount,
    split?.totalAmount, metadata?.joinPrice,
  ]);
}

// Only for creating a new seat. Existing invoices have a separate resume path.
export function newSplitJoinError(
  displayed: PadelGameRecord,
  current?: PadelGameRecord | null,
  afterReservation = false,
): string | null {
  if (!current || current.id !== displayed.id || current.archived || current.status === "CANCELLED") {
    return "Не удалось подтвердить доступность игры. Обновите карточку.";
  }
  if (displayed.metadata?.schedulePaymentVersion === 1 || current.metadata?.schedulePaymentVersion === 1) {
    if (current.metadata?.schedulePaymentVersion !== 1) {
      return "Не удалось проверить оплату игры. Обновите карточку.";
    }
    if (current.status !== "PAID" || current.payment?.paid !== true) {
      return "Ждём подтверждения оплаты игры организатором. После этого можно будет присоединиться.";
    }
  }
  // JOIN_GAME itself updates the roster revision. Pricing and admission terms must still match.
  if (joinTerms(displayed) !== joinTerms(current)) return JOIN_CHANGED;
  if (!afterReservation && (displayed.revision !== current.revision || displayed.updatedAt !== current.updatedAt)) {
    return JOIN_CHANGED;
  }
  return null;
}
