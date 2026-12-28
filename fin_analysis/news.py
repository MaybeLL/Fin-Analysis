"""News and sentiment queries."""

from __future__ import annotations

from typing import Any, Dict, Optional

from .context import Context
from .core.collector import NewsCollector
from .core.relevance import build_matcher, company_terms
from .core.validation import check_range, normalize_symbol
from .core.times import dates_within, db_to_iso
from .errors import FinAnalysisError
from .profiles import find_profile

MAX_DAYS = 30  # per fetch
MAX_REPORT_DAYS = 3650  # stored news only
MAX_NEWS_LIMIT = 100
DEFAULT_MAX_AGE_MINUTES = 60


def _article(row: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "title": row["title"],
        "summary": row["content"],
        "url": row["url"],
        "source": row["source"],
        "published_at": db_to_iso(row["publish_time"]),
        "mentioned_in": row["mentioned_in"],
        "sentiment_score": round(row["sentiment_score"] or 0.0, 3),
        "sentiment_label": row["sentiment_label"],
    }


class NewsService:
    def __init__(self, context: Context, analysis_method: str = "auto"):
        self.context = context
        self._analysis_method = analysis_method
        self._collector: Optional[NewsCollector] = None

    def _get_collector(self) -> NewsCollector:
        """Built on first use because it may load the FinBERT model."""
        if self._collector is None:
            self._collector = NewsCollector(self.context.config, self.context.db)
            self._collector.analyzer.set_analysis_method(self._analysis_method)
        return self._collector

    def collect(self, symbol: str, days: int = 7, max_age_minutes: int = 0) -> Dict[str, Any]:
        """Fetch and store news, returning each provider's status.

        Raises only when no provider could supply data, so callers never mistake a
        failed fetch for a quiet week.
        """
        symbol = normalize_symbol(symbol)
        check_range("days", days, 1, MAX_DAYS)
        sources = self._refresh(symbol, days, max_age_minutes)
        self._raise_if_all_failed(sources)
        return sources

    def _refresh(self, symbol: str, days: int, max_age_minutes: int) -> Dict[str, Any]:
        api_keys = {
            provider: value
            for provider in self.context.news_providers
            if (value := self.context.api_key(provider))
        }
        if "finnhub" in api_keys:
            find_profile(self.context, symbol)  # stores the name used by _select_relevant
        return self._get_collector().collect(
            symbol, self.context.news_providers, api_keys, days, max_age_minutes
        )

    @staticmethod
    def _raise_if_all_failed(sources: Dict[str, Any]) -> None:
        if any(s["status"] in ("ok", "cached") for s in sources.values()):
            return
        errors = [s for s in sources.values() if s["status"] == "error"]
        if errors:
            raise FinAnalysisError(" ".join(s["message"] for s in errors), errors[0]["code"])
        raise FinAnalysisError(
            "No news API key is configured. Run `fin-analysis init`, or set FINNHUB_API_KEY.",
            "NO_API_KEY",
        )

    def _refresh_and_load(self, symbol: str, days: int, max_age_minutes: int):
        """Refresh, then read stored news. Stale news survives a failed refresh."""
        sources = self._refresh(symbol, days, max_age_minutes)
        rows = self.context.db.get_recent_news(symbol, days)
        if not rows:
            self._raise_if_all_failed(sources)
        return sources, rows

    def _select_relevant(self, symbol: str, rows: list[Dict[str, Any]], include_unrelated: bool = False):
        """Drop articles that never mention the company, and describe what was dropped.

        Without a known name only the ticker could match, which would hide real news,
        so nothing is dropped in that case.
        """
        # Read from storage, so that reports on stored news stay offline.
        profile = self.context.db.get_cached("profile", symbol)
        name = profile["payload"].get("name") if profile else None
        extra = self.context.config.get("aliases", {}).get(symbol, [])
        terms = company_terms(symbol, name, extra)
        matcher = build_matcher(symbol, name, extra)
        marked = [{**row, "mentioned_in": matcher(row["title"], row["content"])} for row in rows]
        related = [row for row in marked if row["mentioned_in"]]
        filtered = bool(terms) and not include_unrelated
        relevance = {
            "filtered": filtered,
            "matched_terms": [symbol, *terms],
            "unrelated_news": len(marked) - len(related),
        }
        return (related if filtered else marked), relevance

    def get_news(
        self,
        symbol: str,
        days: int = 7,
        limit: int = 20,
        max_age_minutes: int = DEFAULT_MAX_AGE_MINUTES,
        include_unrelated: bool = False,
    ) -> Dict[str, Any]:
        symbol = normalize_symbol(symbol)
        check_range("days", days, 1, MAX_DAYS)
        check_range("limit", limit, 1, MAX_NEWS_LIMIT)
        sources, rows = self._refresh_and_load(symbol, days, max_age_minutes)
        rows, relevance = self._select_relevant(symbol, rows, include_unrelated)
        return {
            "symbol": symbol,
            "period_days": days,
            "sources": sources,
            "relevance": relevance,
            "total_news": len(rows),
            "news": [_article(row) for row in rows[:limit]],
        }

    def get_sentiment_report(
        self, symbol: str, days: int = 7, max_age_minutes: int = DEFAULT_MAX_AGE_MINUTES
    ) -> Dict[str, Any]:
        """Like stored_report, but fetches first when stored news is stale."""
        symbol = normalize_symbol(symbol)
        check_range("days", days, 1, MAX_DAYS)
        sources, rows = self._refresh_and_load(symbol, days, max_age_minutes)
        rows, relevance = self._select_relevant(symbol, rows)
        return {**self._summarize(symbol, days, rows), "relevance": relevance, "sources": sources}

    def stored_report(self, symbol: str, days: int = 7) -> Dict[str, Any]:
        """Summarize already stored news without touching the network."""
        symbol = normalize_symbol(symbol)
        check_range("days", days, 1, MAX_REPORT_DAYS)
        rows = self.context.db.get_recent_news(symbol, days)
        collections = {provider: self.context.db.get_collection(symbol, provider) for provider in self.context.news_providers}
        if not rows and not any(collections.values()):
            raise FinAnalysisError(
                f"No news has been collected for {symbol}. Run `fin-analysis collect --symbols {symbol}` first.",
                "NOT_COLLECTED",
            )
        sources = {
            provider: {
                "last_success_at": db_to_iso(c["collected_at"]),
                "window_days": c["window_days"],
                "incomplete_dates": dates_within(c["incomplete_dates"], days),
            } if c else {"last_success_at": None}
            for provider, c in collections.items()
        }
        rows, relevance = self._select_relevant(symbol, rows)
        return {**self._summarize(symbol, days, rows), "relevance": relevance, "sources": sources}

    @staticmethod
    def _summarize(symbol: str, days: int, rows: list[Dict[str, Any]]) -> Dict[str, Any]:
        total = len(rows)
        labels = [row["sentiment_label"] for row in rows]
        positive, negative = labels.count("positive"), labels.count("negative")
        average = sum(row["sentiment_score"] or 0.0 for row in rows) / total if total else None
        if average is None:
            overall = "no_data"
        else:
            overall = "positive" if average > 0.1 else "negative" if average < -0.1 else "neutral"
        return {
            "symbol": symbol,
            "period_days": days,
            "total_news": total,
            "sentiment_distribution": {
                "positive": positive,
                "negative": negative,
                "neutral": total - positive - negative,
            },
            "average_sentiment_score": None if average is None else round(average, 3),
            "overall_sentiment": overall,
            "recent_headlines": [row["title"] for row in rows[:5]],
        }
