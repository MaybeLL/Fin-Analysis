import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { HTTP, useHarness } from "./support.js";

const finra = "/data/group/otcMarket/name/consolidatedShortInterest";
const bls = "/publicAPI/v1/timeseries/data/";
const year = new Date().getUTCFullYear();
const treasury = (y: number) =>
  `/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${y}/all`;
const header = 'Date,"1 Mo","10 Yr","3 Mo","5 Yr","2 Yr","30 Yr"\r\n';
const position = {
  symbolCode: "NVDA", settlementDate: "2026-01-15", currentShortPositionQuantity: 100,
  previousShortPositionQuantity: 80, averageDailyVolumeQuantity: 120, daysToCoverQuantity: 1,
  stockSplitFlag: null, revisionFlag: null,
};
const month = (year: string, period: string, value: string, footnotes: object[] = [{}]) =>
  ({ year, period, value, footnotes });
const series = (seriesID: string, ...data: object[]) => ({ seriesID, data });
const success = (...items: object[]) => ({ status: "REQUEST_SUCCEEDED", message: [], Results: { series: items } });

describe("public market data without keys", () => {
  const h = useHarness({}, { finnhub: "", alphaVantage: "" });
  const body = () => JSON.parse(String(h.requests[0].init?.body));

  test("FINRA sorts by settlement, labels the floor and caches independently of display limit", async () => {
    h.api[finra] = [position, { ...position, settlementDate: "2026-01-30", daysToCoverQuantity: 999.99,
      averageDailyVolumeQuantity: 0 }];
    const { result } = await h.cli("short-interest", "nvda", "--limit", "1");
    assert.equal(result.symbol, "NVDA");
    assert.equal(result.source.provider, "FINRA");
    assert.equal(h.requests[0].init?.method, "POST");
    assert.equal(body().compareFilters[0].fieldValue, "NVDA");
    assert.equal(result.observations.length, 1);
    assert.equal(result.as_of, "2026-01-30");
    assert.equal(result.observations[0].days_to_cover, null);
    assert.ok(result.warnings.length);
    const second = (await h.cli("short-interest", "NVDA")).result;
    assert.equal(second.source.status, "cached");
    assert.equal(second.observations[1].short_shares, 100);
    assert.equal(second.observations[1].change_percent, 25);
    assert.equal(second.observations[1].days_to_cover, 1);
    assert.match(second.warnings.join(" "), /1.00/);
    assert.equal(h.calls.length, 1);
  });

  test("maps Berkshire Class B explicitly and withholds split comparisons", async () => {
    h.api[finra] = [{ ...position, symbolCode: "BRKB", stockSplitFlag: "S", revisionFlag: "Y" }];
    const { result } = await h.cli("short-interest", "BRK.B");
    assert.equal(body().compareFilters[0].fieldValue, "BRKB");
    assert.equal(result.symbol, "BRK.B");
    assert.equal(result.observations[0].change_percent, null);
    assert.equal(result.observations[0].revision_flag, "Y");
    assert.match(result.warnings.join(" "), /split/i);
  });

  test("FINRA distinguishes empty, failed, and wrong-symbol responses", async () => {
    for (const [reply, code] of [
      [HTTP(204), "NO_DATA"], [[], "NO_DATA"], [HTTP(403), "PROVIDER_ERROR"], [HTTP(429), "RATE_LIMITED"],
      [[position], "PROVIDER_ERROR"], [{ error: "failed" }, "PROVIDER_ERROR"],
    ]) {
      h.api[finra] = reply;
      const failed = await h.cli("short-interest", "AAPL");
      assert.deepEqual([failed.code, failed.result.code], [1, code]);
    }
  });

  test("Treasury reads tenors by header, crosses the year boundary, and computes basis points", async () => {
    h.api[treasury(year)] = HTTP(200, header + `01/03/${year},4,4.21,4.30,4,4.11,5\r\n`);
    h.api[treasury(year - 1)] = HTTP(200, header + `12/30/${year - 1},4,4.1,4.5,4,,5\r\n`);
    const { result } = await h.cli("macro", "treasury");
    assert.equal(result.source.provider, "U.S. Treasury");
    assert.equal(result.as_of, `${year}-01-03`);
    const [latest, previous] = result.observations;
    assert.equal(latest.yields_percent["10y"], 4.21);
    assert.equal(latest.spread_10y_2y_bps, 10);
    assert.equal(latest.spread_10y_3m_bps, -9);
    assert.equal(previous.spread_10y_2y_bps, null);
    assert.ok(result.warnings.length);
    assert.equal(h.requests[0].url.searchParams.get("type"), "daily_treasury_yield_curve");
    h.api[treasury(year)] = HTTP(200, "<html>access denied</html>");
    const stale = (await h.cli("macro", "treasury", "--max-age=0")).result;
    assert.equal(stale.source.status, "stale");
    assert.equal(stale.source.code, "PROVIDER_ERROR");
    assert.deepEqual(stale.observations, result.observations);
  });

  test("Treasury snapshots without optional warnings are readable", async () => {
    h.context.db.saveCached("macro_treasury", "US", {
      records: [{ date: "2026-12-24", yields_percent: { "3m": 4, "2y": 4.1, "10y": 4.3 } }],
    });
    const { result } = await h.cli("macro", "treasury");
    assert.equal(result.source.status, "cached");
    assert.deepEqual(result.warnings, []);
    assert.equal(result.observations[0].spread_10y_2y_bps, 20);
    assert.deepEqual(h.calls, []);
  });

  test("Treasury uses December during the New Year gap but never masks a network failure", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 0, 1) });
    h.api[treasury(2027)] = HTTP(404);
    h.api[treasury(2026)] = HTTP(200, header + "12/31/2026,4,4.2,4.1,4,4.3,5");
    const { result } = await h.cli("macro", "treasury");
    assert.equal(result.as_of, "2026-12-31");
    assert.match(result.warnings.join(" "), /2027/);
    h.api[treasury(2027)] = new Error("network failure");
    const { result: stale } = await h.cli("macro", "treasury", "--max-age=0");
    assert.deepEqual([stale.source.status, stale.source.code], ["stale", "NETWORK_ERROR"]);
  });

  test("bad FINRA rows cannot overwrite a good snapshot", async () => {
    h.api[finra] = [position];
    await h.cli("short-interest", "NVDA");
    for (const rows of [[position, position], [{ ...position, settlementDate: "2026-02-30" }],
      [{ ...position, currentShortPositionQuantity: -1 }]]) {
      h.api[finra] = rows;
      const { result } = await h.cli("short-interest", "NVDA", "--max-age=0");
      assert.equal(result.source.status, "stale");
      assert.equal(result.source.code, "PROVIDER_ERROR");
      assert.equal(result.as_of, position.settlementDate);
    }
  });

  test("CPI compares exact calendar months using NSA for YoY and SA for MoM, including core", async () => {
    const base = month("2024", "M11", "100");
    const prior = month("2025", "M10", "200");
    h.api[bls] = success(
      series("CUSR0000SA0L1E", prior, month("2025", "M11", "201")),
      series("CUUR0000SA0", base, month("2025", "M11", "103"), month("2025", "M13", "999")),
      series("CUUR0000SA0L1E", base, month("2025", "M11", "104")),
      series("CUSR0000SA0", month("2025", "M11", "205"), month("2025", "M10", "-"), month("2025", "M09", "180")),
    );
    const { result } = await h.cli("macro", "cpi", "--limit=1");
    assert.equal(result.source.provider, "BLS");
    assert.equal(result.as_of, "2025-11");
    assert.equal(result.observations.length, 1);
    const row = result.observations[0];
    assert.equal(row.yoy_percent, 3);
    assert.equal(row.mom_percent, null);
    assert.equal(row.core_yoy_percent, 4);
    assert.equal(row.core_mom_percent, 0.5);
    assert.match(result.warnings.join(" "), /2025-10/);
    assert.equal(body().seriesid.length, 4);
    assert.equal(Number(body().startyear), year - 4); // in January, December data may still be pending
  });

  test("payrolls converts thousands to jobs and preserves preliminary flags; unemployment uses points", async () => {
    h.api[bls] = success(series("CES0000000001", month("2025", "M12", "160010"),
      month("2026", "M01", "160000", [{ code: "P", text: "preliminary" }])));
    const { result } = await h.cli("macro", "payrolls");
    assert.equal(result.observations[0].jobs, 160000000);
    assert.equal(result.observations[0].change_jobs, -10000);
    assert.equal(result.observations[0].preliminary, true);
    h.api[bls] = success(series("LNS14000000", month("2025", "M12", "4.1"), month("2026", "M01", "4.3")));
    const rate = (await h.cli("macro", "unemployment")).result;
    assert.equal(rate.observations[0].rate_percent, 4.3);
    assert.equal(rate.observations[0].change_pp, 0.2);
    assert.equal(h.calls.length, 2);
  });

  test("BLS errors inside HTTP 200 and missing series never become valid data", async () => {
    for (const [reply, code] of [
      [{ status: "REQUEST_NOT_PROCESSED", message: ["Request was throttled."] }, "RATE_LIMITED"],
      [{ status: "REQUEST_FAILED" }, "PROVIDER_ERROR"], [success(), "PROVIDER_ERROR"],
      [success(series("LNS14000000", month("2026", "M01", "bad"))), "PROVIDER_ERROR"],
      [success(series("LNS14000000")), "NO_DATA"],
    ]) {
      h.api[bls] = reply;
      const failed = await h.cli("macro", "unemployment");
      assert.deepEqual([failed.code, failed.result.code], [1, code]);
    }
  });

  test("BLS refresh failures retain the observation date and explain the stale cache", async () => {
    h.api[bls] = success(series("LNS14000000", month("2026", "M01", "4.0")));
    await h.cli("macro", "unemployment");
    h.api[bls] = { status: "REQUEST_NOT_PROCESSED", message: ["Daily query limit reached"] };
    const { result } = await h.cli("macro", "unemployment", "--max-age=0");
    assert.equal(result.source.status, "stale");
    assert.equal(result.source.code, "RATE_LIMITED");
    assert.equal(result.as_of, "2026-01");
    assert.equal(result.observations[0].change_pp, null);
  });

  test("rejects unsupported series and invalid ranges before making requests", async () => {
    for (const args of [["macro", "toString"], ["macro", "gdp"], ["macro", "cpi", "--limit=25"],
      ["short-interest", "AAPL", "--limit=0"], ["macro", "payrolls", "--max-age=-1"], ["short-interest", "A/B"]]) {
      assert.equal((await h.cli(...args)).result.code, "BAD_INPUT");
    }
    assert.deepEqual(h.calls, []);
  });
});
