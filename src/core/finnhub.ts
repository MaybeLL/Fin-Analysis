import { FinAnalysisError, warn } from "../errors.js";
import { isObject, type Json } from "../json.js";
import { getJson, type Params } from "./http.js";
import type { FetchResult, NewsItem } from "./models.js";
import { cleanText } from "./text.js";
import { addDays, datesBetween, toDay, toIso } from "./times.js";

const BASE_URL = "https://finnhub.io/api/v1/";
/** Finnhub silently keeps only the newest ~250 articles (247-250 observed) of a request. */
const NEWS_PAGE_FULL = 240;
const NEWS_MAX_PAGES = 40; // the free tier allows 60 requests per minute
const QUARTERS_KEPT = 12;
const CALENDAR_DAYS_BACK = 30; // as far back as the free tier goes
const CALENDAR_DAYS_AHEAD = 120;

const get = (path: string, apiKey: string, params: Params) =>
  getJson("Finnhub", BASE_URL + path, params, { "X-Finnhub-Token": apiKey });

function unexpected(what: string): FinAnalysisError {
  return new FinAnalysisError(`Finnhub returned an unexpected ${what} response.`, "PROVIDER_ERROR");
}

function expectObject(data: unknown, what: string): Json {
  if (!isObject(data)) throw unexpected(what);
  return data;
}

function expectList(data: unknown, what: string): Json[] {
  if (!Array.isArray(data)) throw unexpected(what);
  return data;
}

function noData(symbol: string, what: string): FinAnalysisError {
  return new FinAnalysisError(
    `Finnhub has no ${what} for ${symbol}. The symbol may be wrong or not covered.`,
    "NO_DATA",
  );
}

function parseNews(data: Json[]): NewsItem[] {
  return data.flatMap((raw) => {
    if (!raw["datetime"]) {
      warn("Finnhub: dropped an article without a valid publish time");
      return [];
    }
    return {
      title: cleanText(raw["headline"]),
      content: cleanText(raw["summary"]),
      url: raw["url"] ?? "",
      publishTime: new Date(raw["datetime"] * 1000),
      source: raw["source"] ?? "Finnhub",
    };
  });
}

/**
 * Page backwards in time until a page is no longer full.
 *
 * An empty result means the provider answered and had no news. A single day can exceed the
 * page size; the rest of that day is unreachable, so it is reported as incomplete. A failure
 * after the first page keeps what was fetched.
 */
export async function fetchNews(symbol: string, apiKey: string, days: number): Promise<FetchResult> {
  let last = toDay(new Date());
  const first = addDays(last, -days);
  const found = new Map<string, NewsItem>();
  const incomplete = new Set<string>();
  const giveUp = () => datesBetween(first, last).forEach((day) => incomplete.add(day));

  for (let page = 0; last >= first; page++) {
    if (page === NEWS_MAX_PAGES) {
      giveUp();
      break;
    }
    let data: Json[];
    try {
      data = expectList(await get("company-news", apiKey, { symbol, from: first, to: last }), "news");
    } catch (error) {
      if (page === 0 || !(error instanceof FinAnalysisError)) throw error;
      warn(`Finnhub: stopped paging ${symbol} early: ${error.message}`);
      giveUp();
      break;
    }
    const items = parseNews(data);
    for (const item of items) found.set(item.url || `${item.title}|${item.publishTime.getTime()}`, item);
    if (data.length < NEWS_PAGE_FULL || items.length === 0) break;

    const oldest = items.map((item) => toDay(item.publishTime)).reduce((a, b) => (a < b ? a : b));
    if (oldest >= last) {
      // One full day: skip past it, or we would request it forever.
      incomplete.add(last);
      last = addDays(last, -1);
    } else {
      last = oldest;
    }
  }
  return { items: [...found.values()], incompleteDates: [...incomplete].sort() };
}

/** Every field is null for unknown symbols and funds. */
export async function fetchProfile(symbol: string, apiKey: string): Promise<Json> {
  const data = expectObject(await get("stock/profile2", apiKey, { symbol }), "profile");
  return {
    name: data["name"] || null,
    currency: data["currency"] || null,
    estimate_currency: data["estimateCurrency"] || null,
    industry: data["finnhubIndustry"] || null,
  };
}

export async function fetchQuote(symbol: string, apiKey: string): Promise<Json> {
  const data = expectObject(await get("quote", apiKey, { symbol }), "quote");
  if (!data["c"] || !data["t"]) throw noData(symbol, "quote"); // unknown symbols come back as a price of 0
  return {
    price: data["c"],
    change: data["d"] ?? null,
    change_percent: data["dp"] ?? null,
    day_open: data["o"] ?? null,
    day_high: data["h"] ?? null,
    day_low: data["l"] ?? null,
    previous_close: data["pc"] ?? null,
    as_of: toIso(new Date(data["t"] * 1000)),
  };
}

export async function fetchMarketStatus(exchange: string, apiKey: string): Promise<Json> {
  const data = expectObject(await get("stock/market-status", apiKey, { exchange }), "market status");
  if (typeof data["isOpen"] !== "boolean") throw unexpected("market status");
  return { is_open: data["isOpen"], session: data["session"] ?? null, holiday: data["holiday"] ?? null };
}

/** Return raw metrics and quarterly series, the latter cut to recent years. */
export async function fetchFundamentals(symbol: string, apiKey: string): Promise<Json> {
  const data = expectObject(await get("stock/metric", apiKey, { symbol, metric: "all" }), "metrics");
  const metric = expectObject(data["metric"], "metrics");
  if (Object.keys(metric).length === 0) throw noData(symbol, "fundamentals");
  const quarterly: Record<string, Json[]> = data["series"]?.["quarterly"] ?? {};
  return {
    metric,
    quarterly: Object.fromEntries(
      Object.entries(quarterly).map(([name, points]) => [name, points.slice(0, QUARTERS_KEPT)]),
    ),
  };
}

/** Return recent EPS surprises and calendar entries around today. */
export async function fetchEarnings(symbol: string, apiKey: string): Promise<Json> {
  const surprises = expectList(await get("stock/earnings", apiKey, { symbol }), "earnings");
  const today = toDay(new Date());
  const range = { from: addDays(today, -CALENDAR_DAYS_BACK), to: addDays(today, CALENDAR_DAYS_AHEAD) };
  const data = expectObject(await get("calendar/earnings", apiKey, { symbol, ...range }), "earnings calendar");
  const calendar: Json[] = data["earningsCalendar"] ?? [];
  if (surprises.length === 0 && calendar.length === 0) throw noData(symbol, "earnings");
  return { surprises, calendar };
}
