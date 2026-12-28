import { FinAnalysisError, warn } from "../errors.js";
import { isObject, type Json } from "../json.js";
import { getJson, type Params } from "./http.js";
import type { FetchResult, NewsItem } from "./models.js";
import { cleanText } from "./text.js";
import { datesBetween, daysAgo, toDay } from "./times.js";
import { round } from "./validation.js";

const URL = "https://www.alphavantage.co/query";
export const NEWS_LIMIT = 1000;
export const DAILY_BARS = 100; // all the free tier returns
export const WEEKLY_BARS = 520;
export const BURST_ATTEMPTS = 5;
/** Daily moves outside this range are checked against the split history. */
const UNUSUAL_MOVE = { low: 0.82, high: 1.22 };

/** Replaceable so that tests do not have to wait. */
export const timing = {
  wait: (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)),
};

export interface Bar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Alpha Vantage reports failures as HTTP 200 with a message, which may echo the API key. */
function toError(data: unknown, apiKey: string): FinAnalysisError {
  const fields = isObject(data) ? data : {};
  const raw = fields["Information"] || fields["Note"] || fields["Error Message"] || "unexpected response";
  const message = String(raw).replaceAll(apiKey, "***");
  const lowered = message.toLowerCase();
  if (["rate limit", "requests per", "call frequency"].some((hint) => lowered.includes(hint))) {
    return new FinAnalysisError(`Alpha Vantage: ${message}`, "RATE_LIMITED");
  }
  // Checked after rate limits, whose message advertises premium endpoints too.
  if (lowered.includes("premium endpoint")) {
    return new FinAnalysisError("Alpha Vantage: this data requires a paid plan.", "PLAN_REQUIRED");
  }
  const badKey = lowered.includes("apikey") || lowered.includes("api key");
  return new FinAnalysisError(`Alpha Vantage: ${message}`, badKey ? "INVALID_API_KEY" : "PROVIDER_ERROR");
}

/** Send a request, waiting out the limit of one request per second. */
async function query(apiKey: string, params: Params): Promise<unknown> {
  for (let attempt = 1; ; attempt++) {
    const data = await getJson("Alpha Vantage", URL, { ...params, apikey: apiKey });
    const tooFast = isObject(data) && String(data["Information"]).toLowerCase().includes("request per second");
    if (!tooFast || attempt === BURST_ATTEMPTS) return data;
    // Random, so parallel processes do not retry in step.
    await timing.wait((1000 + Math.random() * 1500) * attempt);
  }
}

/** Parse "20260102T030405" as UTC. */
function parseTime(value: unknown): Date | null {
  const parts = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)$/.exec(String(value));
  if (!parts) return null;
  const [, y, mo, d, h, mi, s] = parts;
  const time = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}Z`);
  return Number.isNaN(time.getTime()) ? null : time;
}

/** An empty result means the provider answered and had no news. */
export async function fetchNews(symbol: string, apiKey: string, days: number): Promise<FetchResult> {
  const since = daysAgo(days);
  const data = await query(apiKey, {
    function: "NEWS_SENTIMENT",
    tickers: symbol,
    time_from: since.toISOString().slice(0, 16).replace(/[-:]/g, ""),
    sort: "LATEST",
    limit: NEWS_LIMIT,
  });
  if (!isObject(data) || !Array.isArray(data["feed"])) {
    if (isObject(data) && String(data["Information"]).toLowerCase().includes("no articles found")) {
      return { items: [], incompleteDates: [] };
    }
    throw toError(data, apiKey);
  }

  const feed: Json[] = data["feed"];
  const items = feed.flatMap((raw): NewsItem[] => {
    const publishTime = parseTime(raw["time_published"]);
    if (!publishTime) {
      warn("Alpha Vantage: dropped an article without a valid publish time");
      return [];
    }
    return [{
      title: cleanText(raw["title"]),
      content: cleanText(raw["summary"]),
      url: raw["url"] ?? "",
      publishTime,
      source: raw["source"] ?? "Alpha Vantage",
    }];
  });
  if (feed.length < NEWS_LIMIT || items.length === 0) return { items, incompleteDates: [] };
  const oldest = items.map((item) => toDay(item.publishTime)).reduce((a, b) => (a < b ? a : b));
  return { items, incompleteDates: datesBetween(toDay(since), oldest) };
}

/** Return [date, bar] pairs, oldest first. */
async function fetchSeries(name: string, field: string, symbol: string, apiKey: string) {
  const data = await query(apiKey, { function: name, symbol });
  if (isObject(data)) {
    if (isObject(data[field]) && Object.keys(data[field]).length > 0) {
      return Object.entries(data[field] as Record<string, Json>).sort(([a], [b]) => (a < b ? -1 : 1));
    }
    if (String(data["Error Message"]).toLowerCase().includes("invalid api call")) {
      throw new FinAnalysisError(
        `Alpha Vantage has no price history for ${symbol}. The symbol may be wrong or not covered.`,
        "NO_DATA",
      );
    }
  }
  throw toError(data, apiKey);
}

function toBar(date: string, raw: Json, volumeField: string, factor = 1): Bar {
  const price = (field: string) => round(Number(raw[field]) * factor, 4);
  return {
    date,
    open: price("1. open"),
    high: price("2. high"),
    low: price("3. low"),
    close: price("4. close"),
    volume: Math.trunc(Number(raw[volumeField])),
  };
}

export async function fetchWeekly(symbol: string, apiKey: string): Promise<Json> {
  const series = await fetchSeries("TIME_SERIES_WEEKLY_ADJUSTED", "Weekly Adjusted Time Series", symbol, apiKey);
  const prices = series
    .slice(-WEEKLY_BARS)
    .map(([day, raw]) => toBar(day, raw, "6. volume", Number(raw["5. adjusted close"]) / Number(raw["4. close"])));
  return { prices, warnings: [] };
}

/** Daily bars are not adjusted by the provider, so splits are applied here. */
export async function fetchDaily(symbol: string, apiKey: string): Promise<Json> {
  const series = await fetchSeries("TIME_SERIES_DAILY", "Time Series (Daily)", symbol, apiKey);
  const prices = series.slice(-DAILY_BARS).map(([day, raw]) => toBar(day, raw, "5. volume"));
  const unusual = prices.some((bar, i) => {
    const previous = prices[i - 1];
    if (!previous) return false;
    const move = bar.close / previous.close;
    return move <= UNUSUAL_MOVE.low || move >= UNUSUAL_MOVE.high;
  });
  if (!unusual) return { prices, warnings: [] }; // no split, and one request saved

  try {
    const splits = await fetchSplits(symbol, apiKey);
    return { prices: splits.reduce(applySplit, prices), warnings: [] };
  } catch (error) {
    if (!(error instanceof FinAnalysisError)) throw error;
    warn(`Could not look up the splits of ${symbol}: ${error.message}`);
    return {
      prices,
      warnings: [
        "A large one-day move could be a stock split: the split history was unavailable, so prices are unadjusted.",
      ],
    };
  }
}

interface Split {
  date: string;
  factor: number;
}

async function fetchSplits(symbol: string, apiKey: string): Promise<Split[]> {
  const data = await query(apiKey, { function: "SPLITS", symbol });
  if (!isObject(data) || !Array.isArray(data["data"])) throw toError(data, apiKey);
  return data["data"].map((s: Json) => ({ date: s["effective_date"], factor: Number(s["split_factor"]) }));
}

function applySplit(prices: Bar[], { date, factor }: Split): Bar[] {
  const before = prices.findLast((bar) => bar.date < date);
  const after = prices.find((bar) => bar.date >= date);
  if (!before || !after) return prices;
  // Adjust only if the price really moved by the factor, in case the provider already did.
  const fit = before.close / after.close / factor;
  if (!(fit > 0.7 && fit < 1.4)) return prices;
  return prices.map((bar) =>
    bar.date >= date
      ? bar
      : {
          date: bar.date,
          open: round(bar.open / factor, 4),
          high: round(bar.high / factor, 4),
          low: round(bar.low / factor, 4),
          close: round(bar.close / factor, 4),
          volume: Math.round(bar.volume * factor),
        },
  );
}
