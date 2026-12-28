import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { BURST_ATTEMPTS, timing } from "../src/core/alpha-vantage.js";
import { addDays } from "../src/core/times.js";
import { getPriceHistory } from "../src/history.js";
import type { Json } from "../src/json.js";
import { assertCode, useHarness } from "./support.js";

// The real message also mentions premium endpoints, which must not read as "paid data".
const BURST = {
  Information:
    "Thank you for using Alpha Vantage! Please consider spreading out your free API requests more sparingly " +
    "(1 request per second). You may subscribe to any of the premium plans to lift the free key rate limit " +
    "(25 requests per day), raise the per-second burst limit, and instantly unlock all premium endpoints",
};
const h = useHarness();
let waits: number;
beforeEach(() => {
  waits = 0;
  timing.wait = async () => void waits++;
});

/** Daily bars from 2026-01-01, newest first like the real API. */
function bars(...closes: number[]): Json {
  const rows = closes.map((c, i) => [
    addDays("2026-01-01", i),
    { "1. open": `${c}`, "2. high": `${c + 1}`, "3. low": `${c - 1}`, "4. close": `${c}`, "5. volume": "100" },
  ]);
  return { "Time Series (Daily)": Object.fromEntries(rows.reverse()) };
}
const closes = (result: Json) => result["prices"].map((bar: Json) => bar["close"]);

test("daily summary", async () => {
  h.api["TIME_SERIES_DAILY"] = bars(100, 110, 99, 105, 108, 110);
  const result = await getPriceHistory(h.context, "aapl");
  assert.deepEqual([result["symbol"], result["interval"], result["prices"].length], ["AAPL", "daily", 6]);
  assert.deepEqual(result["summary"], {
    start_date: "2026-01-01", end_date: "2026-01-06", change_percent: 10,
    high: 111, high_date: "2026-01-02", low: 98, low_date: "2026-01-03",
    max_drawdown_percent: -10, annualized_volatility_percent: null, average_volume: 100,
  });
  assert.deepEqual(result["returns_percent"], { "5_days": 10, "21_days": null, "63_days": null });
  assert.deepEqual(h.calls, ["TIME_SERIES_DAILY"]);
});

test("the limit shortens prices but not returns", async () => {
  h.api["TIME_SERIES_DAILY"] = bars(100, 110, 99, 105, 108, 110);
  const result = await getPriceHistory(h.context, "AAPL", { limit: 2 });
  assert.deepEqual(closes(result), [108, 110]);
  assert.equal(result["returns_percent"]["5_days"], 10);
});

test("volatility", async () => {
  h.api["TIME_SERIES_DAILY"] = bars(...Array.from({ length: 21 }, (_, i) => (i % 2 ? 101 : 100)));
  const { summary } = await getPriceHistory(h.context, "AAPL");
  assert.equal(summary.annualized_volatility_percent, 16.21); // ln(1.01) * sqrt(20/19) * sqrt(252)
});

test("a split does not look like a crash", async () => {
  h.api["TIME_SERIES_DAILY"] = bars(1000, 1010, 102, 103);
  h.api["SPLITS"] = { data: [{ effective_date: "2026-01-03", split_factor: "10.0000" }] };
  const result = await getPriceHistory(h.context, "AAPL");
  assert.deepEqual(closes(result), [100, 101, 102, 103]);
  assert.equal(result["prices"][0].volume, 1000);
  assert.deepEqual(result["warnings"], []);
});

test("a reverse split does not look like a jump", async () => {
  h.api["TIME_SERIES_DAILY"] = bars(2, 2.2, 21, 20);
  h.api["SPLITS"] = { data: [{ effective_date: "2026-01-03", split_factor: "0.1000" }] };
  assert.deepEqual(closes(await getPriceHistory(h.context, "AAPL")), [20, 22, 21, 20]);
});

test("already adjusted prices are not adjusted twice", async () => {
  h.api["TIME_SERIES_DAILY"] = bars(100, 101, 70, 71);
  h.api["SPLITS"] = { data: [{ effective_date: "2026-01-02", split_factor: "10.0000" }] };
  assert.deepEqual(closes(await getPriceHistory(h.context, "AAPL")), [100, 101, 70, 71]);
});

test("an unverified jump is flagged", async () => {
  h.api["TIME_SERIES_DAILY"] = bars(1000, 100);
  h.api["SPLITS"] = { Information: "This is a premium endpoint." };
  assert.equal((await getPriceHistory(h.context, "AAPL"))["warnings"].length, 1);
});

test("weekly prices are adjusted", async () => {
  const week = (close: string, adjusted: string) => ({
    "1. open": close, "2. high": close, "3. low": close, "4. close": close, "5. adjusted close": adjusted, "6. volume": "1",
  });
  h.api["TIME_SERIES_WEEKLY_ADJUSTED"] = {
    "Weekly Adjusted Time Series": { "2026-01-09": week("110", "110"), "2026-01-02": week("1000", "100") },
  };
  const result = await getPriceHistory(h.context, "AAPL", { interval: "weekly" });
  assert.deepEqual(closes(result), [100, 110]);
  assert.equal(result["prices"][0].high, 100);
});

test("the burst limit is waited out, within bounds", async () => {
  h.api["TIME_SERIES_DAILY"] = () => (h.calls.length > 1 ? bars(100, 101) : BURST);
  assert.equal((await getPriceHistory(h.context, "AAPL"))["prices"].length, 2);
  assert.equal(waits, 1);
  h.calls.length = 0;
  h.api["TIME_SERIES_DAILY"] = BURST;
  await assertCode("RATE_LIMITED", () => getPriceHistory(h.context, "MSFT"));
  assert.equal(h.calls.length, BURST_ATTEMPTS);
});

test("cached, bad input, and unknown symbols", async () => {
  h.api["TIME_SERIES_DAILY"] = bars(100, 101);
  await getPriceHistory(h.context, "AAPL");
  assert.equal((await getPriceHistory(h.context, "AAPL"))["source"].status, "cached");
  assert.equal(h.calls.length, 1);
  await assertCode("BAD_INPUT", () => getPriceHistory(h.context, "AAPL", { interval: "hourly" }));
  await assertCode("BAD_INPUT", () => getPriceHistory(h.context, "AAPL", { interval: "toString" }));
  await assertCode("BAD_INPUT", () => getPriceHistory(h.context, "AAPL", { limit: 101 }));
  h.api["TIME_SERIES_DAILY"] = { "Error Message": "Invalid API call. Please retry" };
  await assertCode("NO_DATA", () => getPriceHistory(h.context, "ZZZZQ"));
});
