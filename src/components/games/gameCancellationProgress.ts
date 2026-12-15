import type {
  ApiResult, PadelGameOrganizerCleanupResult, apiReleaseSubscriptionBookingClaim, apiVerifyBookingCancellation,
} from "../../utils/apiClient";

export const checkingCancellation = "Проверяем отмену записи. Можно закрыть окно, повторять отмену не нужно.";
export const bookingCancelled = "Запись отменена. Завершаем отмену игры и проверяем возврат занятия.";
export const seatReleased = "Игра отменена. Дневной лимит освобождён. Возврат занятия пока не подтверждён.";
export const seatPending = "Игра отменена. Дневной лимит и возврат занятия ещё не подтверждены. Повторять отмену не нужно.";
export const sessionChanged = "Сессия изменилась. Обновите записи перед продолжением.";
export const unknownOutcome = "Не удалось подтвердить отмену. Обновите записи перед повторной попыткой.";

function confirmedCleanup(result: PadelGameOrganizerCleanupResult | null, gameId: string, bookingId: string) {
  if (!gameId || !bookingId || result?.ok !== true || result.dryRun !== false
    || result.processed !== 1 || result.cancelled !== 1 || result.withVivaErrors !== 0
    || !Array.isArray(result.items) || result.items.length !== 1) return null;
  const item = result.items[0];
  return item?.gameId === gameId && item.mode === "GAME_CLEANUP" && item.dryRun === false
    && item.cancelledInLk === true && item.exerciseCancelled === true && Boolean(item.exerciseId)
    && item.blockLocalMutation === false && item.withVivaErrors === false
    && item.refundMethod === "SERVICE" && item.bookingFailedCount === 0
    && Array.isArray(item.bookingIds) && item.bookingIds.includes(bookingId)
    && item.bookingSuccessCount === item.bookingIds.length ? item : null;
}

// A fresh active + history read can overlap the exercise and seat checks.
// Only the original cleanup owns cancellation. The timer never signals success.
export function observeCancellation(
  gameId: string, bookingId: string, current: () => boolean,
  verify: typeof apiVerifyBookingCancellation, release: typeof apiReleaseSubscriptionBookingClaim,
  report: (message: string) => void,
) {
  let finished = false;
  let verified = false;
  let observation: Promise<void> | undefined;
  async function check() {
    if (!current()) return;
    try {
      const { data, error } = await verify(bookingId, { attempts: 1, sessionCurrent: current });
      if (current() && !error && data?.state === "cancelled" && data.bookingId === bookingId
        && (data.record?.isCancelled === true || data.record?.cancelled === true)) {
        verified = true;
        if (!finished) report(bookingCancelled);
      }
    } catch {
      // A failed observation is never proof of a refund.
    }
  }
  const timer = setTimeout(() => {
    report(current() ? checkingCancellation : sessionChanged);
    observation = check();
  }, 3000);

  return async (response: ApiResult<PadelGameOrganizerCleanupResult> | null) => {
    finished = true;
    clearTimeout(timer);
    if (!current()) return sessionChanged;
    const item = response?.status === 200 && !response.error
      ? confirmedCleanup(response.data, gameId, bookingId) : null;
    if (!item) {
      if (verified) return "Запись отменена. Проверьте статус игры и возврат занятия в личном кабинете.";
      return unknownOutcome;
    }
    report(seatPending);
    const receipt = item.gameSeatReceipt;
    if (item.bookingIds?.length === 1 && receipt?.state === "RELEASED"
      && receipt.bookingId === bookingId && receipt.visitReturnVerified === false) {
      // Even if cleanup wins the race, keep the independent booking check.
      await (observation ?? check());
      if (!current()) return sessionChanged;
      return verified ? seatReleased : "Игра отменена. Сведения о записи и возврате занятия требуют проверки.";
    }
    // Older servers and pending seat checks retain the original checked release.
    const result = await release(bookingId, current).catch(() => null);
    if (!current()) return sessionChanged;
    return result?.status === 200 && !result.error && result.data?.ok === true
      && result.data.bookingId === bookingId && result.data.state === "RELEASED" ? seatReleased : seatPending;
  };
}
