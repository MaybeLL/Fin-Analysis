/** Quotes, fundamentals and earnings, using trimmed real Finnhub responses. */

import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";

import { addDays, toDay } from "../src/core/times.js";
import { getEarnings } from "../src/earnings.js";
import { getFundamentals } from "../src/fundamentals.js";
import type { Json } from "../src/json.js";
import { getQuote } from "../src/quotes.js";
import { assertCode, HTTP, useHarness } from "./support.js";

const QUOTE = { c: 345.67, d: 3.24, dp: 0.9462, h: 345.83, l: 342.6, o: 343.575, pc: 342.43, t: 1798146000 };
const UNKNOWN_QUOTE = { c: 0, d: null, dp: null, h: 0, l: 0, o: 0, pc: 0, t: 0 };
const APPLE = { name: "Apple Inc.", currency: "USD", estimateCurrency: "USD", finnhubIndustry: "Technology" };
const METRICS = {
  metric: {
    marketCapitalization: 5023339.5, enterpriseValue: 5067145.5, peTTM: 38.0052, psTTM: 10.4908,
    netProfitMarginTTM: 27.6, revenueGrowthTTMYoy: 15.06, roeTTM: 127.61, beta: 1.0933,
    "52WeekHigh": 360.83, "52WeekHighDate": "2026-11-13", "52WeekLow": 243.42, "52WeekLowDate": "2026-01-20",
    "52WeekPriceReturnDaily": 26.2445,
  },
  series: {
    quarterly: {
      eps: [{ period: "2026-09-26", v: 2.0991 }, { period: "2026-06-27", v: 2.0244 }],
      salesPerShare: [{ period: "2026-09-26", v: 7.8246 }, { period: "2026-06-27", v: 7.4359 }],
      netMargin: [{ period: "2026-09-26", v: 0.2683 }, { period: "2026-06-27", v: 0.2723 }],
      fcfMargin: [{ period: "2026-06-27", v: 0.2917 }],
    },
  },
};
const LIMITED = HTTP(429);
const h = useHarness();

beforeEach(() => {
  Object.assign(h.api, {
    quote: QUOTE,
    "stock/market-status": { exchange: "US", holiday: null, isOpen: false, session: "overnight" },
    "stock/profile2": APPLE,
    "stock/metric": METRICS,
    "stock/earnings": [
      { actual: 1.91, estimate: 1.9271, period: "2026-06-30", quarter: 3, surprisePercent: -0.8873, year: 2026 },
      { actual: 2.1, estimate: 2.0263, period: "2026-09-30", quarter: 4, surprisePercent: 3.6372, year: 2026 },
    ],
    "calendar/earnings": { earningsCalendar: [] },
  });
});

describe("quote", () => {
  test("price, time, and market status", async () => {
    const result = await getQuote(h.context, "aapl");
    assert.deepEqual([result["symbol"], result["price"], result["change_percent"]], ["AAPL", 345.67, 0.9462]);
    assert.equal(result["as_of"], "2026-12-24T21:00:00Z");
    assert.deepEqual(result["market"], { is_open: false, session: "overnight", holiday: null });
    assert.equal(result["source"].status, "ok");
  });

  test("an unknown symbol is an error, not a zero price", async () => {
    h.api["quote"] = UNKNOWN_QUOTE;
    await assertCode("NO_DATA", () => getQuote(h.context, "ZZZZQ"));
  });

  test("cached until the maximum age", async () => {
    await getQuote(h.context, "AAPL");
    assert.equal((await getQuote(h.context, "AAPL"))["source"].status, "cached");
    assert.equal(h.count("quote"), 1);
    await getQuote(h.context, "AAPL", 0);
    assert.equal(h.count("quote"), 2);
  });

  test("a failed refresh returns the old quote marked stale", async () => {
    await getQuote(h.context, "AAPL");
    h.api["quote"] = LIMITED;
    const { source, price } = await getQuote(h.context, "AAPL", 0);
    assert.deepEqual([price, source.status, source.code], [345.67, "stale", "RATE_LIMITED"]);
    await assertCode("RATE_LIMITED", () => getQuote(h.context, "MSFT"));
  });

  test("a failed market status does not lose the quote", async () => {
    for (const reply of [LIMITED, {}]) {
      h.api["stock/market-status"] = reply;
      const result = await getQuote(h.context, "AAPL");
      assert.deepEqual([result["price"], result["market"]], [345.67, null]);
    }
  });
});

describe("fundamentals", () => {
  test("metrics and trend", async () => {
    const result = await getFundamentals(h.context, "AAPL");
    assert.deepEqual([result["name"], result["industry"], result["currency"]], ["Apple Inc.", "Technology", "USD"]);
    assert.equal(result["valuation"].pe_ttm, 38.0052);
    assert.equal(result["valuation"].market_cap_millions, 5023339.5);
    assert.equal(result["valuation"].forward_pe, null);
    assert.equal(result["price"].week_52_high, 360.83);
    assert.deepEqual(result["warnings"], []);
    const [latest, previous] = result["quarterly_trend"];
    assert.deepEqual([latest.period_end, latest.eps, latest.net_margin_percent], ["2026-09-26", 2.0991, 26.83]);
    // Series are joined by date: the newest free-cash-flow value belongs to the older quarter.
    assert.equal(latest.fcf_margin_percent, null);
    assert.equal(previous.fcf_margin_percent, 29.17);
  });

  test("a foreign reporter has no ambiguous amounts", async () => {
    h.api["stock/profile2"] = { ...APPLE, currency: "TWD" };
    const result = await getFundamentals(h.context, "TSM");
    assert.equal(result["valuation"].market_cap_millions, null);
    assert.equal(result["price"].week_52_high, null);
    assert.equal(result["price"].return_52_week_percent, null);
    assert.equal(result["price"].beta, 1.0933);
    assert.equal(result["valuation"].pe_ttm, 38.0052);
    assert.match(result["warnings"][0], /TWD/);
  });

  test("another share class is detected from the price", async () => {
    h.api["quote"] = { ...QUOTE, c: 5.8784 };
    const result = await getFundamentals(h.context, "BRK.B");
    assert.equal(result["price"].week_52_high, null);
    assert.equal(result["quarterly_trend"][0].eps, null);
    assert.equal(result["quarterly_trend"][0].net_margin_percent, 26.83);
    assert.equal(result["valuation"].market_cap_millions, 5023339.5);
    assert.match(result["warnings"][0], /share class/);
  });

  test("lenders have no revenue-based metrics", async () => {
    h.api["stock/metric"] = { ...METRICS, series: { quarterly: { peTTM: [{ period: "2026-09-30", v: 13 }] } } };
    const result = await getFundamentals(h.context, "JPM");
    assert.equal(result["growth"].revenue_ttm_yoy_percent, null);
    assert.equal(result["valuation"].ps_ttm, null);
    assert.equal(result["profitability"].net_margin_percent, null);
    assert.equal(result["profitability"].roe_percent, 127.61);
    assert.deepEqual(result["quarterly_trend"], []);
    assert.equal(result["warnings"].length, 1);
  });

  test("a fund has price data only", async () => {
    h.api["stock/profile2"] = {};
    h.api["stock/metric"] = { metric: { beta: 1.01, "52WeekHigh": 360, "52WeekLow": 300 }, series: {} };
    const result = await getFundamentals(h.context, "SPY");
    assert.deepEqual([result["price"].beta, result["price"].week_52_high, result["valuation"].pe_ttm], [1.01, 360, null]);
    assert.deepEqual(result["warnings"], []);
  });

  test("price figures are withheld when they cannot be checked", async () => {
    h.api["quote"] = LIMITED;
    const result = await getFundamentals(h.context, "AAPL");
    assert.equal(result["price"].week_52_high, null);
    assert.equal(result["valuation"].pe_ttm, 38.0052);
    assert.equal(result["warnings"].length, 1);
  });

  test("an unknown symbol", async () => {
    h.api["stock/metric"] = { metric: {}, series: {} };
    await assertCode("NO_DATA", () => getFundamentals(h.context, "ZZZZQ"));
  });
});

describe("earnings", () => {
  const entry = (offset: number, quarter: number, extra: Json = {}): Json => ({
    date: addDays(toDay(new Date()), offset), hour: "amc", quarter, year: 2027, epsEstimate: 2.9, epsActual: null,
    revenueEstimate: 159589200612, revenueActual: null, ...extra,
  });

  test("history and the earliest upcoming report", async () => {
    const reported = entry(-10, 4, { year: 2026, epsActual: 2.1, revenueActual: 113e9, revenueEstimate: 110e9 });
    h.api["calendar/earnings"] = { earningsCalendar: [entry(110, 2), entry(30, 1), reported] };
    const result = await getEarnings(h.context, "AAPL");
    assert.equal(result["next_report"].date, addDays(toDay(new Date()), 30));
    assert.equal(result["next_report"].timing, "after market close");
    assert.deepEqual(result["history"].map((q: Json) => [q["period"], q["beat"], q["revenue_actual"]]), [
      ["2026-09-30", true, 113e9],
      ["2026-06-30", false, null],
    ]);
    assert.deepEqual(result["warnings"], []);
  });

  test("a missing estimate is not a miss", async () => {
    h.api["stock/earnings"] = [{ actual: 1, estimate: null, period: "2026-09-30", quarter: 3, year: 2026 }];
    const result = await getEarnings(h.context, "AAPL");
    assert.equal(result["history"][0].beat, null);
    assert.equal(result["next_report"], null);
  });

  test("warns when EPS cannot be compared with the price", async () => {
    h.api["quote"] = { ...QUOTE, c: 1.5 };
    assert.match((await getEarnings(h.context, "BRK.B"))["warnings"][0], /share class/);
    h.api["stock/profile2"] = { ...APPLE, currency: "TWD", estimateCurrency: "TWD" };
    assert.match((await getEarnings(h.context, "TSM"))["warnings"][0], /TWD/);
  });

  test("no data", async () => {
    h.api["stock/earnings"] = [];
    await assertCode("NO_DATA", () => getEarnings(h.context, "SPY"));
  });
});

test("bad input is rejected before fetching, malformed replies are reported", async () => {
  for (const query of [getQuote, getFundamentals, getEarnings]) {
    await assertCode("BAD_INPUT", () => query(h.context, "../x"));
    await assertCode("BAD_INPUT", () => query(h.context, "AAPL", -1));
  }
  assert.deepEqual(h.calls, []);
  Object.assign(h.api, { quote: [], "stock/metric": { metric: null }, "stock/earnings": {} });
  for (const query of [getQuote, getFundamentals, getEarnings]) {
    await assertCode("PROVIDER_ERROR", () => query(h.context, "AAPL"));
  }
});
