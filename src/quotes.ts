import { fetchCached, MAX_AGE_LIMIT } from "./caching.js";
import type { Context } from "./context.js";
import { fetchMarketStatus, fetchQuote } from "./core/finnhub.js";
import { checkRange, normalizeSymbol } from "./core/validation.js";
import { FinAnalysisError, warn } from "./errors.js";
import type { Json } from "./json.js";

export const QUOTE_MAX_AGE = 1;

export async function getQuote(context: Context, rawSymbol: string, maxAgeMinutes = QUOTE_MAX_AGE): Promise<Json> {
  const symbol = normalizeSymbol(rawSymbol);
  checkRange("max-age", maxAgeMinutes, 0, MAX_AGE_LIMIT);
  const { payload, source } = await fetchCached(context, "quote", symbol, maxAgeMinutes, fetchQuote);
  return { symbol, currency: "USD", ...payload, market: await marketStatus(context), source };
}

/** The price, or null if it is unavailable. */
export async function findPrice(context: Context, symbol: string): Promise<number | null> {
  try {
    return (await fetchCached(context, "quote", symbol, QUOTE_MAX_AGE, fetchQuote)).payload["price"];
  } catch (error) {
    if (error instanceof FinAnalysisError) return null;
    throw error;
  }
}

/** Whether US markets are open, or null if unknown. Never fails the quote itself. */
async function marketStatus(context: Context): Promise<Json | null> {
  try {
    const { payload, source } = await fetchCached(context, "market_status", "US", QUOTE_MAX_AGE, fetchMarketStatus);
    return source.status === "stale" ? null : payload;
  } catch (error) {
    if (!(error instanceof FinAnalysisError)) throw error;
    warn(`Could not look up the market status: ${error.message}`);
    return null;
  }
}
