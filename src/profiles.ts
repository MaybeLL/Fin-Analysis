import { fetchCached } from "./caching.js";
import type { Context } from "./context.js";
import { fetchProfile } from "./core/finnhub.js";
import { FinAnalysisError, warn } from "./errors.js";
import type { Json } from "./json.js";

const MAX_AGE_MINUTES = 30 * 24 * 60; // names, currencies, and industries hardly ever change

/**
 * Return the company profile, or null if it cannot be looked up.
 *
 * Funds and unknown symbols do have a profile, but its fields are empty.
 */
export async function findProfile(context: Context, symbol: string): Promise<Json | null> {
  try {
    return (await fetchCached(context, "profile", symbol, MAX_AGE_MINUTES, fetchProfile)).payload;
  } catch (error) {
    if (!(error instanceof FinAnalysisError)) throw error;
    warn(`Could not look up the company profile of ${symbol}: ${error.message}`);
    return null;
  }
}
