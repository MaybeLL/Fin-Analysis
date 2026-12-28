from __future__ import annotations

import json
import logging
import time
from typing import Any, Dict, Optional

import schedule

from . import keys
from .core.collector import FETCHERS, NewsCollector
from .core.db import NewsDatabase
from .core.relevance import build_matcher, company_terms
from .core.symbols import normalize_symbol
from .core.times import dates_within, db_to_iso
from .errors import FinAnalysisError
from .paths import default_config_path

logger = logging.getLogger(__name__)

MAX_DAYS = 30  # per fetch
MAX_REPORT_DAYS = 3650  # stored news only
MAX_NEWS_LIMIT = 100
DEFAULT_MAX_AGE_MINUTES = 60


def _check_range(name: str, value: int, low: int, high: int) -> None:
    if not low <= value <= high:
        raise FinAnalysisError(f"{name} must be between {low} and {high}, got {value}.", "BAD_INPUT")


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


class StockNewsAnalyzer:
    def __init__(self, config_file: Optional[str] = None, db_path: Optional[str] = None):
        self.config_file = config_file or default_config_path()
        self.db_path = db_path
        self.config = self.load_config(self.config_file)
        self.collector: NewsCollector | None = None
        self.running = False
        # analyzer lives inside collector; keep a handle for method toggling behavior
        self._analysis_method = "auto"

    def load_config(self, config_file: str) -> Dict[str, Any]:
        try:
            with open(config_file, "r", encoding="utf-8") as f:
                config = json.load(f)
        except FileNotFoundError:
            config = {
                "stocks": ["AAPL", "GOOGL", "MSFT", "TSLA"],
                "api_keys": {
                    "alpha_vantage": "YOUR_ALPHA_VANTAGE_API_KEY",
                    "finnhub": "YOUR_FINNHUB_API_KEY",
                },
                "schedule": {"interval_hours": 4, "start_time": "09:00"},
                "analysis": {"sentiment_threshold": 0.1, "max_news_per_stock": 50},
            }
            with open(config_file, "w", encoding="utf-8") as f:
                json.dump(config, f, indent=2, ensure_ascii=False)
        return self._resolve_api_keys(config)

    def _resolve_api_keys(self, config: Dict[str, Any]) -> Dict[str, Any]:
        """Resolve API keys with precedence: env/.env > sqlite settings > config.json.

        Preferred for agent/CI usage so secrets never need to touch config.json.
        """
        keys.load_dotenv()  # idempotent; honors .env even when not entered via the CLI
        db = NewsDatabase(self.db_path)
        api_keys = config.setdefault("api_keys", {})
        for provider, (value, _source) in keys.resolve_all(config, db).items():
            if value:
                api_keys[provider] = value
        return config

    def _ensure_collector(self):
        if not self.collector:
            self.collector = NewsCollector(self.config, db_path=self.db_path)
            self.collector.analyzer.set_analysis_method(self._analysis_method)
        return self.collector

    def set_analysis_method(self, method: str):
        self._analysis_method = method
        if self.collector:
            self.collector.analyzer.set_analysis_method(method)

    def get_analysis_method(self) -> str:
        return self._analysis_method

    def collect_news_for_stock(self, symbol: str, days: int = 7, max_age_minutes: int = 0) -> Dict[str, Any]:
        """Fetch and store news, returning each provider's status.

        Raises only when no provider could supply data, so callers never mistake a
        failed fetch for a quiet week.
        """
        symbol = normalize_symbol(symbol)
        _check_range("days", days, 1, MAX_DAYS)
        sources = self._refresh(symbol, days, max_age_minutes)
        self._raise_if_all_failed(sources)
        return sources

    def _refresh(self, symbol: str, days: int, max_age_minutes: int) -> Dict[str, Any]:
        api_keys = {
            provider: value
            for provider, (value, _source) in keys.resolve_all(self.config, NewsDatabase(self.db_path)).items()
            if value
        }
        return self._ensure_collector().collect(symbol, api_keys, days, max_age_minutes)

    @staticmethod
    def _raise_if_all_failed(sources: Dict[str, Any]) -> None:
        if any(s["status"] in ("ok", "cached") for s in sources.values()):
            return
        errors = [s for s in sources.values() if s["status"] == "error"]
        if errors:
            raise FinAnalysisError(" ".join(s["message"] for s in errors), errors[0]["code"])
        raise FinAnalysisError(
            "No news API key is configured. Run `fin-analysis init`, or set "
            "ALPHA_VANTAGE_API_KEY or FINNHUB_API_KEY.",
            "NO_API_KEY",
        )

    def _refresh_and_load(self, symbol: str, days: int, max_age_minutes: int):
        """Refresh, then read stored news. Stale news survives a failed refresh."""
        sources = self._refresh(symbol, days, max_age_minutes)
        rows = NewsDatabase(self.db_path).get_recent_news(symbol, days)
        if not rows:
            self._raise_if_all_failed(sources)
        return sources, rows

    def _select_relevant(self, symbol: str, rows: list[Dict[str, Any]], include_unrelated: bool = False):
        """Drop articles that never mention the company, and describe what was dropped.

        Without a known name only the ticker could match, which would hide real news,
        so nothing is dropped in that case.
        """
        company = NewsDatabase(self.db_path).get_company(symbol)
        name = company["name"] if company else None
        extra = self.config.get("aliases", {}).get(symbol, [])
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
        _check_range("days", days, 1, MAX_DAYS)
        _check_range("limit", limit, 1, MAX_NEWS_LIMIT)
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
        """Like generate_analysis_report, but fetches first when stored news is stale."""
        symbol = normalize_symbol(symbol)
        _check_range("days", days, 1, MAX_DAYS)
        sources, rows = self._refresh_and_load(symbol, days, max_age_minutes)
        rows, relevance = self._select_relevant(symbol, rows)
        return {**self._summarize(symbol, days, rows), "relevance": relevance, "sources": sources}

    def run_collection_cycle(self) -> None:
        for sym in self.config.get("stocks", []):
            try:
                self.collect_news_for_stock(sym)
            except FinAnalysisError as e:
                logger.error("Collecting %s failed: [%s] %s", sym, e.code, e)
            time.sleep(1)

    def generate_analysis_report(self, symbol: str, days: int = 7) -> Dict[str, Any]:
        """Summarize already stored news without touching the network."""
        symbol = normalize_symbol(symbol)
        _check_range("days", days, 1, MAX_REPORT_DAYS)
        db = NewsDatabase(self.db_path)
        rows = db.get_recent_news(symbol, days)
        collections = {provider: db.get_collection(symbol, provider) for provider in FETCHERS}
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

    def start_scheduler(self):
        interval_hours = self.config.get("schedule", {}).get("interval_hours", 4)
        schedule.every(interval_hours).hours.do(self.run_collection_cycle)
        self.running = True
        try:
            while self.running:
                schedule.run_pending()
                time.sleep(60)
        except KeyboardInterrupt:
            self.running = False

