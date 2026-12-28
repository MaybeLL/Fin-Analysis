export interface NewsItem {
  title: string;
  content: string;
  url: string;
  publishTime: Date;
  source: string;
}

export type SentimentLabel = "positive" | "negative" | "neutral";

export interface ScoredNewsItem extends NewsItem {
  sentimentScore: number;
  sentimentLabel: SentimentLabel;
}

export interface FetchResult {
  items: NewsItem[];
  /** UTC dates (YYYY-MM-DD) for which the provider withheld some articles. */
  incompleteDates: string[];
}
