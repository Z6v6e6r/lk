import {
  apiCreatePadelGameDraft,
  apiCreatePadelGameRecord,
  apiFetchPadelGamesByBookingReferences,
  apiFetchPadelGameByPaymentRef,
  type PadelGameRecordPayload,
} from "./apiClient";
import {
  persistServerGameDraftWithReadback,
  persistRecoveredSubscriptionGameWithReadback,
  type ServerGameDraftPersistenceResult,
} from "./serverGameDraftPersistencePolicy";

export {
  isExactServerGameDraftReadback,
  type ServerGameDraftPersistenceDependencies,
  type ServerGameDraftPersistenceResult,
} from "./serverGameDraftPersistencePolicy";

export async function persistServerGameDraftBeforeRedirect(
  paymentRefRaw: string,
  payload: PadelGameRecordPayload,
  bookingIdsRaw: string[] = [],
): Promise<ServerGameDraftPersistenceResult> {
  return persistServerGameDraftWithReadback(paymentRefRaw, payload, bookingIdsRaw, {
    createDraft: apiCreatePadelGameDraft,
    lookupDraft: (paymentRef, bookingIds) => apiFetchPadelGameByPaymentRef(
      paymentRef,
      bookingIds,
      { mode: "combined" },
    ),
  });
}

export async function persistRecoveredSubscriptionGame(
  payload: PadelGameRecordPayload, existingCardOnly: boolean, isCurrent: () => boolean,
) {
  return persistRecoveredSubscriptionGameWithReadback(payload, existingCardOnly, isCurrent, {
    createGame: apiCreatePadelGameRecord,
    lookup: async (paymentRef, bookingIds) => {
      const result = await apiFetchPadelGamesByBookingReferences(paymentRef, bookingIds, { requirePhysicalMatchCount: true });
      const games = result.data?.games ?? [];
      const complete = result.data?.complete === true && !result.error && result.status === 200;
      return {
        data: complete && games.length === 1 ? games[0] : null,
        error: result.error,
        status: result.status,
        missing: complete && games.length === 0,
      };
    },
  });
}
