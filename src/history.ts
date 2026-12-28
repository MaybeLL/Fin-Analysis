/**
 * Past prices with returns, range, and drawdown.
 *
 * Daily bars cover about 100 trading days and are adjusted for splits. Weekly bars go back
 * years and are adjusted for splits and dividends.
 */

import { fetchCached, MAX_AGE_LIMIT, type Fetcher } from "./caching.js";
import type { Context } from "./context.js";
import { DAILY_BARS, fetchDaily, fetchWeekly, WEEKLY_BARS, type Bar } from "./core/alpha-vantage.js";
import { checkRange, normalizeSymbol, round } from "./core/validation.js";
import { FinAnalysisError } from "./errors.js";
import type { Json } from "./json.js";

export const HISTORY_MAX_AGE = 12 * 60; // the free tier allows only 25 requests per day
const MIN_RETURNS_FOR_VOLATILITY = 10;

interface Interval {
  fetcher: Fetcher;
  defaultLimit: number;
  maxLimit: number;
  returnWindows: Record<string, number>;
  periodsPerYear: number;
  adjustedFor: string[];
}

const INTERVALS: Record<string, Interval> = {
  daily: {
    fetcher: fetchDaily,
    defaultLimit: DAILY_BARS,
    maxLimit: DAILY_BARS,
    returnWindows: { "5_days": 5, "21_days": 21, "63_days": 63 },
    periodsPerYear: 252,
    adjustedFor: ["splits"],
  },
  weekly: {
    fetcher: fetchWeekly,
    defaultLimit: 52,
    maxLimit: WEEKLY_BARS,
    returnWindows: { "4_weeks": 4, "13_weeks": 13, "26_weeks": 26, "1_year": 52, "3_years": 156, "5_years": 260 },
    periodsPerYear: 52,
    adjustedFor: ["splits", "dividends"],
  },
};

export async function getPriceHistory(
  context: Context,
  rawSymbol: string,
  options: { interval?: string; limit?: number; maxAgeMinutes?: number } = {},
): Promise<Json> {
  const symbol = normalizeSymbol(rawSymbol);
  const { interval = "daily", maxAgeMinutes = HISTORY_MAX_AGE } = options;
  const spec = Object.hasOwn(INTERVALS, interval) ? INTERVALS[interval] : undefined;
  if (!spec) {
    const known = Object.keys(INTERVALS).join(", ");
    throw new FinAnalysisError(`interval must be one of ${known}, got ${JSON.stringify(interval)}.`, "BAD_INPUT");
  }
  const limit = options.limit ?? spec.defaultLimit;
  checkRange("limit", limit, 1, spec.maxLimit);
  checkRange("max-age", maxAgeMinutes, 0, MAX_AGE_LIMIT);

  const { payload, source } = await fetchCached(
    context, `history_${interval}`, symbol, maxAgeMinutes, spec.fetcher, "alpha_vantage",
  );
  const prices: Bar[] = payload["prices"];
  const shown = prices.slice(-limit);
  return {
    symbol,
    currency: "USD",
    interval,
    adjusted_for: spec.adjustedFor,
    returns_percent: Object.fromEntries(
      Object.entries(spec.returnWindows).map(([name, bars]) => [name, returnOver(prices, bars)]),
    ),
    summary: summarize(shown, spec.periodsPerYear),
    prices: shown,
    warnings: payload["warnings"],
    source,
  };
}

const change = (before: Bar, after: Bar) => round((after.close / before.close - 1) * 100, 2);

function returnOver(prices: Bar[], bars: number): number | null {
  const before = prices.at(-1 - bars);
  return before ? change(before, prices.at(-1)!) : null;
}

/** Describe exactly the prices that are returned. Changes are close to close. */
function summarize(prices: Bar[], periodsPerYear: number): Json {
  const first = prices[0]!;
  const last = prices.at(-1)!;
  const highest = prices.reduce((a, b) => (b.high > a.high ? b : a));
  const lowest = prices.reduce((a, b) => (b.low < a.low ? b : a));
  return {
    start_date: first.date,
    end_date: last.date,
    change_percent: change(first, last),
    high: highest.high,
    high_date: highest.date,
    low: lowest.low,
    low_date: lowest.date,
    max_drawdown_percent: maxDrawdown(prices),
    annualized_volatility_percent: volatility(prices, periodsPerYear),
    average_volume: Math.round(prices.reduce((sum, bar) => sum + bar.volume, 0) / prices.length),
  };
}

function maxDrawdown(prices: Bar[]): number {
  let peak = 0;
  let worst = 0;
  for (const { close } of prices) {
    peak = Math.max(peak, close);
    worst = Math.min(worst, close / peak - 1);
  }
  return round(worst * 100, 2);
}

function volatility(prices: Bar[], periodsPerYear: number): number | null {
  const returns = prices.slice(1).map((bar, i) => Math.log(bar.close / prices[i]!.close));
  if (returns.length < MIN_RETURNS_FOR_VOLATILITY) return null; // too few points to mean anything
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const variance = returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / (returns.length - 1);
  return round(Math.sqrt(variance * periodsPerYear) * 100, 2);
}
