import type { Context } from "./context.js";
import * as alphaVantage from "./core/alpha-vantage.js";
import type { NewsRow } from "./core/db.js";
import * as finnhub from "./core/finnhub.js";
import { classify } from "./core/lexicon.js";
import type { FetchResult } from "./core/models.js";
import { buildMatcher, companyTerms, type Mention } from "./core/relevance.js";
import { datesWithin, dbToIso, isFresh } from "./core/times.js";
import { checkRange, normalizeSymbol, round } from "./core/validation.js";
import { FinAnalysisError } from "./errors.js";
import type { Json } from "./json.js";
import type { Provider } from "./keys.js";
import { MAX_AGE_LIMIT } from "./caching.js";
import { findProfile } from "./profiles.js";

export const NEWS_MAX_AGE = 60;
const MAX_DAYS = 30; // per fetch
const MAX_REPORT_DAYS = 3650; // stored news only
const MAX_LIMIT = 100;

const FETCHERS: Record<Provider, (symbol: string, apiKey: string, days: number) => Promise<FetchResult>> = {
  alpha_vantage: alphaVantage.fetchNews,
  finnhub: finnhub.fetchNews,
};

export interface SourceStatus {
  status: "ok" | "cached" | "skipped" | "error";
  fetched?: number;
  code?: string;
  message?: string;
  last_success_at: string | null;
  incomplete_dates?: string[];
}
type Sources = Record<string, SourceStatus>;
type MarkedRow = NewsRow & { mentioned_in: Mention };

export interface NewsOptions {
  days?: number;
  limit?: number;
  maxAgeMinutes?: number;
  includeUnrelated?: boolean;
}

/**
 * Fetch and store news, returning each provider's status.
 *
 * Throws only when no provider could supply data, so callers never mistake a failed fetch
 * for a quiet week.
 */
export async function collectNews(context: Context, rawSymbol: string, days = 7): Promise<Sources> {
  const symbol = normalizeSymbol(rawSymbol);
  checkRange("days", days, 1, MAX_DAYS);
  const sources = await refresh(context, symbol, days, 0);
  throwIfAllFailed(sources);
  return sources;
}

export async function getNews(context: Context, rawSymbol: string, options: NewsOptions = {}): Promise<Json> {
  const { days = 7, limit = 20, maxAgeMinutes = NEWS_MAX_AGE, includeUnrelated = false } = options;
  const symbol = normalizeSymbol(rawSymbol);
  checkRange("limit", limit, 1, MAX_LIMIT);
  const { sources, rows } = await refreshAndLoad(context, symbol, days, maxAgeMinutes);
  const { selected, relevance } = selectRelevant(context, symbol, rows, includeUnrelated);
  return {
    symbol,
    period_days: days,
    sources,
    relevance,
    total_news: selected.length,
    news: selected.slice(0, limit).map(toArticle),
  };
}

/** Summarize sentiment, fetching first when stored news is stale. */
export async function getSentimentReport(
  context: Context,
  rawSymbol: string,
  days = 7,
  maxAgeMinutes = NEWS_MAX_AGE,
): Promise<Json> {
  const symbol = normalizeSymbol(rawSymbol);
  const { sources, rows } = await refreshAndLoad(context, symbol, days, maxAgeMinutes);
  const { selected, relevance } = selectRelevant(context, symbol, rows);
  return { ...summarize(symbol, days, selected), relevance, sources };
}

/** Summarize already stored news without touching the network. */
export function getStoredReport(context: Context, rawSymbol: string, days = 7): Json {
  const symbol = normalizeSymbol(rawSymbol);
  checkRange("days", days, 1, MAX_REPORT_DAYS);
  const rows = context.db.getRecentNews(symbol, days);
  const collections = context.newsProviders.map((p) => [p, context.db.getCollection(symbol, p)] as const);
  if (rows.length === 0 && collections.every(([, collection]) => !collection)) {
    throw new FinAnalysisError(
      `No news has been collected for ${symbol}. Run \`fin-analysis collect ${symbol}\` first.`,
      "NOT_COLLECTED",
    );
  }
  const sources = Object.fromEntries(
    collections.map(([provider, c]) => [
      provider,
      c
        ? {
            last_success_at: dbToIso(c.collectedAt),
            window_days: c.windowDays,
            incomplete_dates: datesWithin(c.incompleteDates, days),
          }
        : { last_success_at: null },
    ]),
  );
  const { selected, relevance } = selectRelevant(context, symbol, rows);
  return { ...summarize(symbol, days, selected), relevance, sources };
}

/** Provider failures become part of the status; they never throw here. */
async function refresh(context: Context, symbol: string, days: number, maxAgeMinutes: number): Promise<Sources> {
  const providers = context.newsProviders;
  if (providers.includes("finnhub") && context.apiKey("finnhub")) {
    await findProfile(context, symbol); // stores the name used by selectRelevant
  }
  const sources: Sources = {};
  for (const provider of providers) {
    sources[provider] = await refreshFrom(context, provider, symbol, days, maxAgeMinutes);
  }
  return sources;
}

async function refreshFrom(
  context: Context,
  provider: Provider,
  symbol: string,
  days: number,
  maxAgeMinutes: number,
): Promise<SourceStatus> {
  const previous = context.db.getCollection(symbol, provider);
  const lastSuccess = previous && dbToIso(previous.collectedAt);
  if (previous && previous.windowDays >= days && isFresh(previous.collectedAt, maxAgeMinutes)) {
    return {
      status: "cached",
      last_success_at: lastSuccess,
      incomplete_dates: datesWithin(previous.incompleteDates, days),
    };
  }
  const apiKey = context.apiKey(provider);
  if (!apiKey) return { status: "skipped", code: "NO_API_KEY", last_success_at: lastSuccess };

  let result: FetchResult;
  try {
    result = await FETCHERS[provider](symbol, apiKey, days);
  } catch (error) {
    if (!(error instanceof FinAnalysisError)) throw error;
    return { status: "error", code: error.code, message: error.message, last_success_at: lastSuccess };
  }
  const scored = result.items.map((item) => {
    const { score, label } = classify(`${item.title}. ${item.content}`);
    return { ...item, sentimentScore: score, sentimentLabel: label };
  });
  context.db.saveNews(symbol, scored);
  const collectedAt = context.db.recordCollection(symbol, provider, days, result.incompleteDates);
  return {
    status: "ok",
    fetched: result.items.length,
    last_success_at: dbToIso(collectedAt),
    incomplete_dates: result.incompleteDates,
  };
}

function throwIfAllFailed(sources: Sources): void {
  const statuses = Object.values(sources);
  if (statuses.some((s) => s.status === "ok" || s.status === "cached")) return;
  const errors = statuses.filter((s) => s.status === "error");
  if (errors.length > 0) {
    throw new FinAnalysisError(errors.map((s) => s.message).join(" "), errors[0]!.code!);
  }
  throw new FinAnalysisError(
    "No news API key is configured. Run `fin-analysis init`, or set FINNHUB_API_KEY.",
    "NO_API_KEY",
  );
}

/** Refresh, then read stored news. Stale news survives a failed refresh. */
async function refreshAndLoad(context: Context, symbol: string, days: number, maxAgeMinutes: number) {
  checkRange("days", days, 1, MAX_DAYS);
  checkRange("max-age", maxAgeMinutes, 0, MAX_AGE_LIMIT);
  const sources = await refresh(context, symbol, days, maxAgeMinutes);
  const rows = context.db.getRecentNews(symbol, days);
  if (rows.length === 0) throwIfAllFailed(sources);
  return { sources, rows };
}

/**
 * Drop articles that never mention the company, and describe what was dropped.
 *
 * Without a known name only the ticker could match, which would hide real news, so nothing
 * is dropped in that case.
 */
function selectRelevant(context: Context, symbol: string, rows: NewsRow[], includeUnrelated = false) {
  // Read from storage, so that reports on stored news stay offline.
  const name: string | null = context.db.getCached("profile", symbol)?.payload["name"] ?? null;
  const aliases = context.aliases(symbol);
  const terms = companyTerms(symbol, name, aliases);
  const matcher = buildMatcher(symbol, name, aliases);
  const marked: MarkedRow[] = rows.map((row) => ({ ...row, mentioned_in: matcher(row.title, row.content ?? "") }));
  const related = marked.filter((row) => row.mentioned_in);
  const filtered = terms.length > 0 && !includeUnrelated;
  return {
    selected: filtered ? related : marked,
    relevance: { filtered, matched_terms: [symbol, ...terms], unrelated_news: marked.length - related.length },
  };
}

function toArticle(row: MarkedRow): Json {
  return {
    title: row.title,
    summary: row.content,
    url: row.url,
    source: row.source,
    published_at: dbToIso(row.publish_time),
    mentioned_in: row.mentioned_in,
    sentiment_score: round(row.sentiment_score ?? 0, 3),
    sentiment_label: row.sentiment_label,
  };
}

function summarize(symbol: string, days: number, rows: MarkedRow[]): Json {
  const count = (label: string) => rows.filter((row) => row.sentiment_label === label).length;
  const positive = count("positive");
  const negative = count("negative");
  const average = rows.length ? rows.reduce((sum, row) => sum + (row.sentiment_score ?? 0), 0) / rows.length : null;
  const overall =
    average === null ? "no_data" : average > 0.1 ? "positive" : average < -0.1 ? "negative" : "neutral";
  return {
    symbol,
    period_days: days,
    total_news: rows.length,
    sentiment_distribution: { positive, negative, neutral: rows.length - positive - negative },
    average_sentiment_score: average === null ? null : round(average, 3),
    overall_sentiment: overall,
    recent_headlines: rows.slice(0, 5).map((row) => row.title),
  };
}
