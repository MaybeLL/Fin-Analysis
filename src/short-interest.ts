import { fetchCached, MAX_AGE_LIMIT } from "./caching.js";
import type { Context } from "./context.js";
import { fetchShortInterest } from "./core/finra.js";
import { checkRange, normalizeSymbol, round } from "./core/validation.js";
import type { Json } from "./json.js";

export const SHORT_INTEREST_MAX_AGE = 360;

export async function getShortInterest(
  context: Context, rawSymbol: string, limit = 6, maxAgeMinutes = SHORT_INTEREST_MAX_AGE,
) {
  const symbol = normalizeSymbol(rawSymbol);
  checkRange("limit", limit, 1, 24);
  checkRange("max-age", maxAgeMinutes, 0, MAX_AGE_LIMIT);
  const { payload, source } = await fetchCached(context, "short_interest", symbol, maxAgeMinutes, fetchShortInterest, null);
  const warnings = new Set<string>();
  const observations = (payload.records as Json[]).slice(0, limit).map((row) => {
    const split = !!row.stockSplitFlag && row.stockSplitFlag !== "N";
    const previous = row.previousShortPositionQuantity;
    const volume = row.averageDailyVolumeQuantity;
    const days = row.daysToCoverQuantity;
    const comparable = !split && Number.isSafeInteger(previous) && previous > 0;
    if (split) warnings.add("FINRA flagged a stock split. Change is withheld for that settlement.");
    else if (!comparable) warnings.add("Change is unavailable where previous short interest is missing or zero.");
    const hasVolume = Number.isSafeInteger(volume) && volume >= 0;
    const hasDays = hasVolume && volume > 0 && Number.isFinite(days) && days > 0 && days < 999.99;
    if (!hasDays) warnings.add("Days to cover unavailable or capped by FINRA.");
    if (hasDays && days === 1) warnings.add("FINRA reports ratios of one day or less as 1.00 days to cover.");
    return {
      settlement_date: row.settlementDate,
      short_shares: row.currentShortPositionQuantity,
      change_percent: comparable ? round((row.currentShortPositionQuantity / previous - 1) * 100, 2) : null,
      average_daily_volume_shares: hasVolume ? volume : null,
      days_to_cover: hasDays ? days : null,
      split_flag: row.stockSplitFlag ?? null,
      revision_flag: row.revisionFlag ?? null,
    };
  });
  return {
    symbol, provider_symbol: payload.provider_symbol, as_of: observations[0].settlement_date,
    observations, warnings: [...warnings], source: { provider: "FINRA", ...source },
  };
}
