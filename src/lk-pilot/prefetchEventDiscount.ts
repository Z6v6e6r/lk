import type { ApiResult } from "../utils/apiClient";

export function prefetchEventDiscount<Quote extends { expiresAt: number }>(
  load: (signal: AbortSignal) => Promise<ApiResult<{ quotes: Quote[] }>>,
  prefetchSignal: AbortSignal,
  isSameSession: () => boolean,
) {
  const pending = load(prefetchSignal).catch(() => null);

  return async (signal: AbortSignal) => {
    const result = await pending;
    if (signal.aborted) return null;
    const quotes = result?.data?.quotes;
    const expired = Array.isArray(quotes) && quotes.some(quote => quote?.expiresAt <= Date.now());
    if (result && !prefetchSignal.aborted && isSameSession() && !expired) return result;
    return load(signal);
  };
}
