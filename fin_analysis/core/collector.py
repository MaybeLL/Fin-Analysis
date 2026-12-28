from __future__ import annotations

import logging
from dataclasses import replace
from datetime import timedelta
from typing import Any, Callable, Dict

from ..errors import FinAnalysisError
from ..paths import default_model_cache_dir
from .analyzer import NewsAnalyzer
from .db import NewsDatabase
from .models import FetchResult, NewsItem
from .providers import fetch_alpha_vantage, fetch_company_name, fetch_finnhub
from .times import dates_within, db_to_iso, from_db, utc_now

logger = logging.getLogger(__name__)

Fetcher = Callable[[str, str, int], FetchResult]

FETCHERS: Dict[str, Fetcher] = {
    "alpha_vantage": fetch_alpha_vantage,
    "finnhub": fetch_finnhub,
}


class NewsCollector:
    """Fetches news from every configured provider, scores it, and stores it."""

    def __init__(self, config: Dict[str, Any] | None = None, db_path: str | None = None):
        self.config = config or {}
        analysis = self.config.get("analysis", {})
        self.analyzer = NewsAnalyzer(
            use_finbert=analysis.get("use_finbert", True),
            cache_dir=analysis.get("model_cache_dir") or default_model_cache_dir(),
        )
        self.database = NewsDatabase(db_path)

    def collect(self, symbol: str, api_keys: Dict[str, str], days: int, max_age_minutes: int = 0) -> Dict[str, Any]:
        """Return a per-provider status map; provider failures never raise."""
        self._ensure_company_name(symbol, api_keys.get("finnhub"))
        return {
            provider: self._collect_from(provider, symbol, api_keys.get(provider), days, max_age_minutes)
            for provider in FETCHERS
        }

    def _ensure_company_name(self, symbol: str, finnhub_key: str | None) -> None:
        """Look the name up once; without it news is simply not filtered by relevance."""
        if not finnhub_key or self.database.get_company(symbol):
            return
        try:
            self.database.save_company(symbol, fetch_company_name(symbol, finnhub_key))
        except FinAnalysisError as e:
            logger.warning("Could not look up the company name of %s: %s", symbol, e)

    def _collect_from(
        self, provider: str, symbol: str, api_key: str | None, days: int, max_age_minutes: int
    ) -> Dict[str, Any]:
        previous = self.database.get_collection(symbol, provider)
        last_success = db_to_iso(previous["collected_at"]) if previous else None
        if self._is_fresh(previous, days, max_age_minutes):
            return {
                "status": "cached",
                "last_success_at": last_success,
                "incomplete_dates": dates_within(previous["incomplete_dates"], days),
            }
        if not api_key:
            return {"status": "skipped", "code": "NO_API_KEY", "last_success_at": last_success}
        try:
            result = FETCHERS[provider](symbol, api_key, days)
        except FinAnalysisError as e:
            return {"status": "error", "code": e.code, "message": str(e), "last_success_at": last_success}

        self.database.save_many(symbol, [self._scored(item) for item in result.items])
        collected_at = self.database.record_collection(symbol, provider, days, result.incomplete_dates)
        return {
            "status": "ok",
            "fetched": len(result.items),
            "last_success_at": db_to_iso(collected_at),
            "incomplete_dates": result.incomplete_dates,
        }

    @staticmethod
    def _is_fresh(previous: Dict[str, Any] | None, days: int, max_age_minutes: int) -> bool:
        if not previous or previous["window_days"] < days:
            return False
        return utc_now() - from_db(previous["collected_at"]) < timedelta(minutes=max_age_minutes)

    def _scored(self, item: NewsItem) -> NewsItem:
        score, label = self.analyzer.analyze_sentiment(f"{item.title}. {item.content}")
        return replace(item, sentiment_score=score, sentiment_label=label)
