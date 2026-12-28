/**
 * Valuation, profitability, growth, and quarterly trends.
 *
 * Finnhub's figures look uniform but are not, so ambiguous ones are withheld (null) and
 * explained in `warnings` instead of being passed on:
 *
 * - Foreign companies: amounts may be in the reporting currency, for the home listing.
 * - Some share classes (BRK.B) return the per-share figures of another class (BRK.A).
 * - Lenders: revenue excludes interest in some periods, which breaks every ratio built on
 *   it. They are recognizable by having no quarterly revenue series.
 */

import { fetchCached, MAX_AGE_LIMIT } from "./caching.js";
import type { Context } from "./context.js";
import { fetchFundamentals } from "./core/finnhub.js";
import { checkRange, normalizeSymbol, round } from "./core/validation.js";
import type { Json } from "./json.js";
import { findProfile } from "./profiles.js";
import { findPrice } from "./quotes.js";

export const FUNDAMENTALS_MAX_AGE = 24 * 60;
const TREND_QUARTERS = 8;

/** Output name -> Finnhub name. Percentages are already in percent. */
const SECTIONS: Record<string, Record<string, string>> = {
  valuation: {
    market_cap_millions: "marketCapitalization",
    enterprise_value_millions: "enterpriseValue",
    pe_ttm: "peTTM",
    forward_pe: "forwardPE",
    peg_ttm: "pegTTM",
    ps_ttm: "psTTM",
    pb: "pb",
    price_to_fcf_ttm: "pfcfShareTTM",
    ev_to_ebitda_ttm: "evEbitdaTTM",
    dividend_yield_ttm_percent: "currentDividendYieldTTM",
  },
  profitability: {
    gross_margin_percent: "grossMarginTTM",
    operating_margin_percent: "operatingMarginTTM",
    net_margin_percent: "netProfitMarginTTM",
    roe_percent: "roeTTM",
    roa_percent: "roaTTM",
  },
  growth: {
    revenue_ttm_yoy_percent: "revenueGrowthTTMYoy",
    revenue_quarter_yoy_percent: "revenueGrowthQuarterlyYoy",
    revenue_5y_annualized_percent: "revenueGrowth5Y",
    eps_ttm_yoy_percent: "epsGrowthTTMYoy",
    eps_quarter_yoy_percent: "epsGrowthQuarterlyYoy",
    eps_5y_annualized_percent: "epsGrowth5Y",
  },
  financial_health: {
    debt_to_equity: "totalDebt/totalEquityQuarterly",
    current_ratio: "currentRatioQuarterly",
  },
  price: {
    beta: "beta",
    week_52_high: "52WeekHigh",
    week_52_high_date: "52WeekHighDate",
    week_52_low: "52WeekLow",
    week_52_low_date: "52WeekLowDate",
    return_52_week_percent: "52WeekPriceReturnDaily",
    return_year_to_date_percent: "yearToDatePriceReturnDaily",
  },
};
const AMOUNTS = ["market_cap_millions", "enterprise_value_millions"];
const LISTING_PRICES = Object.keys(SECTIONS["price"]!).filter((name) => name !== "beta");
const REVENUE_BASED = [
  "ps_ttm", "gross_margin_percent", "operating_margin_percent", "net_margin_percent",
  "revenue_ttm_yoy_percent", "revenue_quarter_yoy_percent", "revenue_5y_annualized_percent",
];
const PER_SHARE = ["eps", "revenue_per_share"];
/** Output name -> Finnhub series and multiplier. Series margins are fractions. */
const TREND: Record<string, [series: string, factor: number]> = {
  eps: ["eps", 1],
  revenue_per_share: ["salesPerShare", 1],
  gross_margin_percent: ["grossMargin", 100],
  operating_margin_percent: ["operatingMargin", 100],
  net_margin_percent: ["netMargin", 100],
  fcf_margin_percent: ["fcfMargin", 100],
};

type Series = Record<string, { period: string; v: number | null }[]>;

export async function getFundamentals(
  context: Context,
  rawSymbol: string,
  maxAgeMinutes = FUNDAMENTALS_MAX_AGE,
): Promise<Json> {
  const symbol = normalizeSymbol(rawSymbol);
  checkRange("max-age", maxAgeMinutes, 0, MAX_AGE_LIMIT);
  const { payload, source } = await fetchCached(context, "fundamentals", symbol, maxAgeMinutes, fetchFundamentals);
  const metric: Json = payload["metric"];
  const quarterly: Series = payload["quarterly"];
  const profile = await findProfile(context, symbol);
  const { withheld, warnings } = await findAmbiguities(context, symbol, profile, metric, quarterly);

  const sections = Object.entries(SECTIONS).map(([section, fields]) => [
    section,
    Object.fromEntries(
      Object.entries(fields).map(([name, key]) => [name, withheld.has(name) ? null : rounded(metric[key])]),
    ),
  ]);
  return {
    symbol,
    name: profile?.["name"] ?? null,
    industry: profile?.["industry"] ?? null,
    currency: profile?.["currency"] ?? null,
    ...Object.fromEntries(sections),
    quarterly_trend: trend(quarterly, withheld),
    warnings,
    source,
  };
}

/** Return the output names to withhold and the reasons. */
async function findAmbiguities(
  context: Context,
  symbol: string,
  profile: Json | null,
  metric: Json,
  quarterly: Series,
): Promise<{ withheld: Set<string>; warnings: string[] }> {
  const withheld = new Set<string>();
  const warnings: string[] = [];
  const withhold = (names: string[], reason: string) => {
    names.forEach((name) => withheld.add(name));
    warnings.push(reason);
  };
  const currency: string | null = profile?.["currency"] ?? null;

  if (!profile) {
    withhold(
      [...AMOUNTS, ...LISTING_PRICES],
      "Reporting currency could not be determined, so amounts and price ranges are withheld.",
    );
  } else if (currency !== null && currency !== "USD") {
    withhold(
      [...AMOUNTS, ...LISTING_PRICES],
      `Reports in ${currency}. Per-share figures are in ${currency} per ordinary share, which can differ from ` +
        "one US-traded ADR; do not combine them with the USD price. Amounts and price ranges are withheld " +
        "because their currency is ambiguous. Ratios are usable.",
    );
  } else {
    const matches = await priceMatchesRange(context, symbol, metric);
    if (matches === null) {
      withhold(LISTING_PRICES, "Price range withheld: it could not be checked against the current price.");
    } else if (!matches) {
      withhold(
        [...LISTING_PRICES, ...PER_SHARE],
        "The provider's per-share data belongs to a different share class, so per-share figures and " +
          "price ranges are withheld. Ratios are usable.",
      );
    }
  }

  if (currency && !quarterly["salesPerShare"]?.length) {
    withhold(
      REVENUE_BASED,
      "Revenue-based metrics are withheld: the provider has no reliable revenue series for this company, " +
        "which is typical for banks and other lenders.",
    );
  }
  return { withheld, warnings };
}

/** Whether the current price is plausible for the 52-week range; null if unknown. */
async function priceMatchesRange(context: Context, symbol: string, metric: Json): Promise<boolean | null> {
  const low = metric["52WeekLow"];
  const high = metric["52WeekHigh"];
  if (!low || !high) return null;
  const price = await findPrice(context, symbol);
  if (price === null) return null;
  return low * 0.7 <= price && price <= high * 1.4; // the range can lag the price by a day or more
}

/** Join the series by date, newest first. They can have gaps or end early. */
function trend(quarterly: Series, withheld: Set<string>): Json[] {
  const values = Object.entries(TREND).map(([name, [series, factor]]) => ({
    name,
    factor,
    hidden: withheld.has(name) && PER_SHARE.includes(name),
    byPeriod: new Map((quarterly[series] ?? []).map((point) => [point.period, point.v])),
  }));
  const periods = [...new Set(values.flatMap(({ byPeriod }) => [...byPeriod.keys()]))].sort().reverse();
  return periods.slice(0, TREND_QUARTERS).map((period) => ({
    period_end: period,
    ...Object.fromEntries(
      values.map(({ name, factor, hidden, byPeriod }) => [name, hidden ? null : rounded(byPeriod.get(period), factor)]),
    ),
  }));
}

function rounded(value: unknown, factor = 1): unknown {
  return typeof value === "number" ? round(value * factor, 4) : (value ?? null);
}
