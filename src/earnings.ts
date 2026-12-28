import { fetchCached, MAX_AGE_LIMIT } from "./caching.js";
import type { Context } from "./context.js";
import { fetchEarnings } from "./core/finnhub.js";
import { toDay } from "./core/times.js";
import { checkRange, normalizeSymbol } from "./core/validation.js";
import type { Json } from "./json.js";
import { findProfile } from "./profiles.js";
import { findPrice } from "./quotes.js";

export const EARNINGS_MAX_AGE = 24 * 60;
const TIMING: Record<string, string> = {
  bmo: "before market open",
  amc: "after market close",
  dmh: "during market hours",
};

/** Results against expectations, and the next report date. */
export async function getEarnings(
  context: Context,
  rawSymbol: string,
  maxAgeMinutes = EARNINGS_MAX_AGE,
): Promise<Json> {
  const symbol = normalizeSymbol(rawSymbol);
  checkRange("max-age", maxAgeMinutes, 0, MAX_AGE_LIMIT);
  const { payload, source } = await fetchCached(context, "earnings", symbol, maxAgeMinutes, fetchEarnings);
  const surprises: Json[] = payload["surprises"];
  const calendar: Json[] = payload["calendar"];
  const profile = await findProfile(context, symbol);
  const currency: string | null = profile?.["estimate_currency"] || profile?.["currency"] || null;
  return {
    symbol,
    currency,
    next_report: nextReport(calendar),
    history: history(surprises, calendar),
    warnings: await findWarnings(context, symbol, currency, surprises),
    source,
  };
}

async function findWarnings(
  context: Context,
  symbol: string,
  currency: string | null,
  surprises: Json[],
): Promise<string[]> {
  if (currency === null) return ["The currency of these figures could not be determined."];
  if (currency !== "USD") {
    return [
      `Figures are in ${currency}, and EPS may be per ordinary share rather than per ADR; ` +
        "do not combine EPS with the USD price.",
    ];
  }
  // A quarter's EPS above the share price means it is for another class: BRK.B gets BRK.A figures.
  const largest = Math.max(0, ...surprises.map((quarter) => Math.abs(quarter["actual"] ?? 0)));
  const price = await findPrice(context, symbol);
  return price !== null && largest > price
    ? ["EPS appears to be for a different share class; do not combine it with this symbol's price."]
    : [];
}

function nextReport(calendar: Json[]): Json | null {
  const today = toDay(new Date());
  const [entry] = calendar
    .filter((e) => (e["epsActual"] ?? null) === null && (e["date"] ?? "") >= today)
    .sort((a, b) => (a["date"] < b["date"] ? -1 : 1));
  if (!entry) return null;
  return {
    date: entry["date"],
    timing: TIMING[entry["hour"]] ?? null,
    fiscal_year: entry["year"] ?? null,
    fiscal_quarter: entry["quarter"] ?? null,
    eps_estimate: entry["epsEstimate"] ?? null,
    revenue_estimate: entry["revenueEstimate"] ?? null,
  };
}

/** Newest first. Revenue is only known for reports still in the calendar window. */
function history(surprises: Json[], calendar: Json[]): Json[] {
  const period = (quarter: Json): string => quarter["period"] ?? "";
  return surprises
    .toSorted((a, b) => (period(a) < period(b) ? 1 : -1))
    .map((quarter) => {
      const actual: number | null = quarter["actual"] ?? null;
      const estimate: number | null = quarter["estimate"] ?? null;
      const report = calendar.find((e) => e["year"] === quarter["year"] && e["quarter"] === quarter["quarter"]);
      return {
        fiscal_year: quarter["year"] ?? null,
        fiscal_quarter: quarter["quarter"] ?? null,
        period: quarter["period"] ?? null,
        eps_actual: actual,
        eps_estimate: estimate,
        surprise_percent: quarter["surprisePercent"] ?? null,
        beat: actual === null || estimate === null ? null : actual > estimate,
        reported_on: report?.["date"] ?? null,
        revenue_actual: report?.["revenueActual"] ?? null,
        revenue_estimate: report?.["revenueEstimate"] ?? null,
      };
    });
}
