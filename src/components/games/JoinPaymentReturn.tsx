import { useEffect, useRef, useState } from "react";
import { apiFetchPadelGameRecord, apiUpdatePadelGameRecord, getServ2Origin, request, type PadelGameRecord } from "../../utils/apiClient";
import { readAuthToken } from "../../utils/authTokenStorage";
import { joinOperation, pendingParticipantCheckout, reconcileParticipant } from "./residencyJoinSettlement";

export function JoinPaymentReturn({ orderId, clientId, gameId, capacity, onConfirmed }: {
  orderId: string; clientId: string; gameId: string;
  capacity: (game: PadelGameRecord) => number;
  onConfirmed: (game: PadelGameRecord) => void;
}) {
  const [check, retry] = useState(0);
  const [link, setLink] = useState<{ url: string; expires: number; current: () => boolean } | null>(null);
  const [state, setState] = useState<"checking" | "pending" | "confirmed">("checking");
  const notify = useRef(onConfirmed);
  useEffect(() => { notify.current = onConfirmed; }, [onConfirmed]);
  useEffect(() => {
    const session = readAuthToken();
    setLink(null);
    const controller = new AbortController();
    const current = () => !!session && !controller.signal.aborted && session === readAuthToken();
    const read = async () => {
      const result = await reconcileParticipant({ gameId, clientId, orderId }, {
        current, capacity,
        receipt: async () => {
          const query = new URLSearchParams({ operationId: joinOperation(orderId) });
          const response = await request<unknown>('/lk/games/split/join-result?' + query, {
            method: "GET", baseUrl: getServ2Origin() || "", auth: true, retries: 0, cache: "no-store", signal: controller.signal,
          });
          const row = response.status === 200 && !response.error ? response.data : null;
          if (current() && row && typeof row === "object") {
            const bill = row as Record<string, unknown>;
            if (bill.schemaVersion === 1 && bill.recovery === "SPLIT_JOIN_RESULT_V1" && bill.state === "CONFIRMED"
              && bill.mode === "join" && bill.operationId === joinOperation(orderId) && bill.paymentRef === orderId
              && bill.gameId === gameId && bill.settlementState === "PAYMENT_REQUIRED"
              && typeof bill.paymentUrl === "string" && /^https:\/\/pay\.vivacrm\.ru(?::443)?\/[^\s\\]*$/i.test(bill.paymentUrl)
              && Date.parse(String(bill.deadlineAt)) > Date.now() && session) {
              const draft = await apiFetchPadelGameRecord(gameId, { retries: 0, cache: "no-store" });
              const expires = current() && !draft.error && draft.data
                && pendingParticipantCheckout({ gameId, clientId, orderId }, bill, draft.data, capacity(draft.data));
              if (expires) setLink({ url: bill.paymentUrl, expires, current });
            }
          }
          return row;
        },
        game: async () => {
          const response = await apiFetchPadelGameRecord(gameId, { retries: 0, cache: "no-store" });
          return response.error ? null : response.data;
        },
        patch: update => apiUpdatePadelGameRecord(gameId, update),
      });
      if (current() && result) {
        notify.current(result);
        setState("confirmed");
      } else if (!controller.signal.aborted) setState("pending");
    };
    void read().catch(() => { if (!controller.signal.aborted) setState("pending"); });
    const resume = () => { setLink(null); setState("checking"); retry(value => value + 1); };
    const onShow = (event: PageTransitionEvent) => { if (event.persisted) resume(); };
    window.addEventListener("pageshow", onShow);
    return () => { controller.abort(); window.removeEventListener("pageshow", onShow); };
  }, [gameId, clientId, orderId, capacity, check]);
  return <div aria-busy={state === "checking"}>
    <p role="status">{state === "checking" ? "Проверяем оплату участия…" : state === "confirmed"
      ? "Оплата подтверждена. Вы в составе игры." : "Оплата или место в составе пока не подтверждены. Не оплачивайте повторно."}</p>
    {state === "pending" && link && <button className="details-roster-action" type="button" onClick={() => {
      if (link.current() && Date.now() < link.expires) window.location.assign(link.url);
      else { setLink(null); retry(value => value + 1); }
    }}>Открыть исходный счёт</button>}
    {state === "pending" && <button className="details-roster-action" type="button"
      onClick={() => { setLink(null); setState("checking"); retry(value => value + 1); }}>Проверить оплату участия</button>}
  </div>;
}
