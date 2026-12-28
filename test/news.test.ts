import assert from "node:assert/strict";
import { describe, mock, test } from "node:test";

import { NEWS_LIMIT } from "../src/core/alpha-vantage.js";
import { addDays, toDay } from "../src/core/times.js";
import { collectNews, getNews, getSentimentReport, getStoredReport } from "../src/news.js";
import type { Json } from "../src/json.js";
import { article, assertCode, HTTP, useHarness } from "./support.js";

const LIMITED = HTTP(429);
const both = { news_providers: ["alpha_vantage", "finnhub"] };

describe("news from two providers", () => {
  const h = useHarness(both);
  const setup = (alphaVantage: unknown, finnhub: unknown) =>
    Object.assign(h.api, { NEWS_SENTIMENT: alphaVantage, "company-news": finnhub });

  test("partial failure is reported next to the news", async () => {
    setup(LIMITED, [article()]);
    const result = await getNews(h.context, "aapl");
    assert.equal(result["symbol"], "AAPL");
    assert.equal(result["total_news"], 1);
    assert.equal(result["news"][0].sentiment_label, "positive");
    assert.match(result["news"][0].published_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    assert.equal(result["sources"].alpha_vantage.code, "RATE_LIMITED");
    assert.equal(result["sources"].finnhub.status, "ok");
  });

  test("total failure throws instead of looking like no news", async () => {
    setup(LIMITED, HTTP(401));
    await assertCode("RATE_LIMITED", () => getNews(h.context, "AAPL"));
    await assertCode("RATE_LIMITED", () => collectNews(h.context, "AAPL"));
  });

  test("failure falls back to stored news", async () => {
    setup({ feed: [] }, [article()]);
    await getNews(h.context, "AAPL");
    setup(LIMITED, LIMITED);
    const result = await getNews(h.context, "AAPL", { maxAgeMinutes: 0 });
    assert.equal(result["total_news"], 1);
    assert.equal(result["sources"].finnhub.status, "error");
    assert.ok(result["sources"].finnhub.last_success_at);
  });

  test("Alpha Vantage news is parsed", async () => {
    const time = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "");
    setup({ feed: [{ title: "Apple &amp; co", time_published: time }, { title: "undated" }] }, []);
    const result = await getNews(h.context, "AAPL");
    assert.deepEqual(result["news"].map((n: Json) => n["title"]), ["Apple & co"]);
    assert.deepEqual(result["sources"].alpha_vantage.incomplete_dates, []);

    setup({ Information: "No articles found. Please adjust the time range." }, []);
    assert.equal((await getNews(h.context, "MSFT"))["sources"].alpha_vantage.status, "ok");
  });

  test("a full Alpha Vantage response reports gaps", async () => {
    const time = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "");
    setup({ feed: Array(NEWS_LIMIT).fill({ title: "Apple", time_published: time }) }, []);
    assert.equal((await getNews(h.context, "AAPL"))["sources"].alpha_vantage.incomplete_dates.length, 8);
  });

  test("Alpha Vantage failures are classified without leaking the key", async () => {
    const cases: [string, Json][] = [
      ["RATE_LIMITED", { Information: "We have detected your API key as av-key and our rate limit is 25 requests per day." }],
      ["PLAN_REQUIRED", { Information: "Thank you! This is a premium endpoint." }],
      ["INVALID_API_KEY", { "Error Message": "the parameter apikey is invalid or missing." }],
      ["PROVIDER_ERROR", { Information: "Invalid inputs av-key" }],
      ["PROVIDER_ERROR", {}],
    ];
    for (const [code, reply] of cases) {
      setup(reply, []);
      const { alpha_vantage: status } = (await getNews(h.context, "AAPL", { maxAgeMinutes: 0 }))["sources"];
      assert.equal(status.code, code);
      assert.ok(!status.message.includes("av-key"));
    }
  });
});

describe("news", () => {
  const h = useHarness();

  test("Alpha Vantage news is opt-in", async () => {
    h.api["company-news"] = [];
    assert.deepEqual(Object.keys((await getNews(h.context, "AAPL"))["sources"]), ["finnhub"]);
    assert.equal(h.count("NEWS_SENTIMENT"), 0);
  });

  test("Finnhub failures are classified", async () => {
    const cases: [string, unknown][] = [
      ["INVALID_API_KEY", HTTP(401)],
      ["PLAN_REQUIRED", HTTP(403)],
      ["RATE_LIMITED", HTTP(429)],
      ["PROVIDER_ERROR", HTTP(500)],
      ["PROVIDER_ERROR", HTTP(200, "<html>")],
      ["PROVIDER_ERROR", { error: "nope" }],
      ["NETWORK_ERROR", new Error("failed: https://host/?token=fh-key")],
    ];
    for (const [code, reply] of cases) {
      h.api["company-news"] = reply;
      const error = await assertCode(code, () => getNews(h.context, "AAPL"));
      assert.ok(!error.message.includes("fh-key"));
    }
  });

  test("genuinely no news is a success", async () => {
    h.api["company-news"] = [];
    assert.deepEqual((await getNews(h.context, "AAPL"))["news"], []);
    const report = getStoredReport(h.context, "AAPL");
    assert.equal(report["total_news"], 0);
    assert.equal(report["average_sentiment_score"], null);
    assert.equal(report["overall_sentiment"], "no_data");
  });

  test("results are cached until a wider window is requested", async () => {
    h.api["company-news"] = [];
    await getNews(h.context, "AAPL", { days: 7 });
    assert.equal((await getNews(h.context, "AAPL", { days: 3 }))["sources"].finnhub.status, "cached");
    assert.equal(h.count("company-news"), 1);
    await getNews(h.context, "AAPL", { days: 14 });
    assert.equal(h.count("company-news"), 2);
  });

  test("the limit does not change the total", async () => {
    h.api["company-news"] = [1, 2, 3].map((id) => article("Apple", id));
    const result = await getNews(h.context, "AAPL", { limit: 2 });
    assert.deepEqual([result["news"].length, result["total_news"]], [2, 3]);
  });

  test("unrelated news is counted but not returned or scored", async () => {
    h.api["company-news"] = [article(), article("Nike shares plunge", 2)];
    const result = await getNews(h.context, "AAPL");
    assert.deepEqual(result["news"].map((n: Json) => [n["title"], n["mentioned_in"]]), [["Apple beats estimates", "title"]]);
    assert.equal(result["relevance"].unrelated_news, 1);
    assert.equal((await getSentimentReport(h.context, "AAPL"))["sentiment_distribution"].negative, 0);
    assert.equal((await getNews(h.context, "AAPL", { includeUnrelated: true }))["total_news"], 2);
    assert.equal(h.count("stock/profile2"), 1);
  });

  test("news is not filtered when the company name is unknown", async () => {
    h.api["company-news"] = [article("Stocks rally")];
    for (const profile of [{}, LIMITED]) {
      h.api["stock/profile2"] = profile;
      const result = await getNews(h.context, profile === LIMITED ? "XYZ" : "SPY");
      assert.equal(result["total_news"], 1);
      assert.equal(result["relevance"].filtered, false);
    }
  });

  test("stored reports need a previous collection but reach further back", async () => {
    await assertCode("NOT_COLLECTED", () => getStoredReport(h.context, "AAPL"));
    h.api["company-news"] = [article()];
    await getNews(h.context, "AAPL");
    assert.equal(getStoredReport(h.context, "AAPL", 90)["total_news"], 1);
    await assertCode("BAD_INPUT", () => getSentimentReport(h.context, "AAPL", 90));
  });

  test("bad input is rejected before fetching", async () => {
    await assertCode("BAD_INPUT", () => getNews(h.context, "../x"));
    for (const options of [{ days: 0 }, { limit: 0 }, { limit: 101 }, { maxAgeMinutes: -1 }]) {
      await assertCode("BAD_INPUT", () => getNews(h.context, "AAPL", options));
    }
    assert.deepEqual(h.calls, []);
  });

  test("a bad config is explained", async () => {
    for (const config of [{ news_providers: ["nope"] }, { news_providers: [] }, { aliases: { AAPL: "iPhone" } }]) {
      Object.assign(h.context.config, { news_providers: ["finnhub"], aliases: {} }, config);
      h.api["company-news"] = [];
      await assertCode("BAD_CONFIG", () => getNews(h.context, "AAPL"));
    }
  });
});

describe("paging", () => {
  const h = useHarness();
  const today = toDay(new Date());
  const ago = (days: number) => addDays(today, -days);

  /** Like the real API: only the newest 250 articles in the range. Keys are days ago. */
  function serve(perDay: Record<number, number>, failAfter = Infinity): void {
    const all = Object.entries(perDay).flatMap(([days, count]) =>
      Array.from({ length: count }, (_, i) => article("Apple", `${days}-${i}`, {
        datetime: Date.parse(ago(Number(days))) / 1000 + i,
      })),
    );
    h.api["company-news"] = ({ from, to }: Record<string, string>) => {
      if (h.count("company-news") > failAfter) return LIMITED;
      const day = (a: Json) => toDay(new Date(a["datetime"] * 1000));
      return all
        .filter((a) => day(a) >= from! && day(a) <= to!)
        .sort((a, b) => b["datetime"] - a["datetime"])
        .slice(0, 250);
    };
  }
  const fetchFive = async () => (await collectNews(h.context, "AAPL", 5))["finnhub"]!;

  test("a quiet stock needs one request", async () => {
    serve({ 2: 10, 1: 10 });
    const status = await fetchFive();
    assert.deepEqual([status.fetched, status.incomplete_dates, h.count("company-news")], [20, [], 1]);
  });

  test("pages until everything is fetched, without duplicates", async () => {
    serve({ 5: 100, 4: 200, 3: 200, 2: 200, 1: 200, 0: 50 });
    const status = await fetchFive();
    assert.deepEqual([status.fetched, status.incomplete_dates], [950, []]);
  });

  test("a day above the cap is reported and older days are still fetched", async () => {
    serve({ 3: 30, 2: 400, 1: 30 });
    const status = await fetchFive();
    assert.deepEqual([status.fetched, status.incomplete_dates], [310, [ago(2)]]);
  });

  test("a rate limit midway keeps partial results", async () => {
    serve({ 4: 200, 3: 200, 2: 200, 1: 200 }, 1);
    const status = await fetchFive();
    assert.equal(status.fetched, 250);
    assert.deepEqual(status.incomplete_dates, [ago(5), ago(4), ago(3), ago(2)]);

    // The gaps survive caching and follow the requested window.
    const cached = (await getNews(h.context, "AAPL", { days: 3 }))["sources"].finnhub;
    assert.deepEqual([cached.status, cached.incomplete_dates], ["cached", [ago(3), ago(2)]]);
    assert.equal(getStoredReport(h.context, "AAPL")["sources"].finnhub.incomplete_dates.length, 4);
  });

  test("the cache expires", async () => {
    serve({ 1: 1 });
    await getNews(h.context, "AAPL");
    mock.timers.enable({ apis: ["Date"], now: Date.now() + 61 * 60_000 });
    try {
      assert.equal((await getNews(h.context, "AAPL"))["sources"].finnhub.status, "ok");
    } finally {
      mock.timers.reset();
    }
  });
});

describe("without API keys", () => {
  const h = useHarness({}, { finnhub: "", alphaVantage: "" });
  test("the missing key is named", async () => {
    await assertCode("NO_API_KEY", () => getNews(h.context, "AAPL"));
    assert.deepEqual(h.calls, []);
  });
});
