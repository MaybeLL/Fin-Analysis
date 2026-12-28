import type { Context } from "./context.js";
import { dbToIso, isFresh } from "./core/times.js";
import { FinAnalysisError } from "./errors.js";
import type { Json } from "./json.js";
import type { Provider } from "./keys.js";

export const MAX_AGE_LIMIT = 365 * 24 * 60;

export type Fetcher = (symbol: string, apiKey: string) => Promise<Json>;

export interface Cached {
  payload: Json;
  source: { status: "ok" | "cached" | "stale"; fetched_at: string; code?: string; message?: string };
}

/**
 * Return stored data if fresh, otherwise fetch it from the provider and store it.
 *
 * Pass null for public endpoints to skip key resolution. Omitting the provider uses Finnhub.
 * When the fetch fails, older data is returned with status "stale" and the reason; the error
 * is thrown only when there is nothing to fall back to.
 */
export async function fetchCached(
  context: Context,
  kind: string,
  symbol: string,
  maxAgeMinutes: number,
  ...request: [fetcher: Fetcher, provider?: Provider] | [fetcher: (symbol: string) => Promise<Json>, provider: null]
): Promise<Cached> {
  const stored = context.db.getCached(kind, symbol);
  if (stored && isFresh(stored.fetchedAt, maxAgeMinutes)) {
    return { payload: stored.payload, source: { status: "cached", fetched_at: dbToIso(stored.fetchedAt) } };
  }
  let payload: Json;
  try {
    const [fetcher, provider] = request;
    payload = provider === null
      ? await fetcher(symbol)
      : await fetcher(symbol, context.requireApiKey(provider ?? "finnhub"));
  } catch (error) {
    if (!stored || !(error instanceof FinAnalysisError)) throw error;
    return {
      payload: stored.payload,
      source: {
        status: "stale",
        fetched_at: dbToIso(stored.fetchedAt),
        code: error.code,
        message: error.message,
      },
    };
  }
  const fetchedAt = context.db.saveCached(kind, symbol, payload);
  return { payload, source: { status: "ok", fetched_at: dbToIso(fetchedAt) } };
}
