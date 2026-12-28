"""Shared fixtures: an isolated service whose providers are mocked."""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import Mock, patch

from fin_analysis.context import load_context
from fin_analysis.core import collector, finnhub
from fin_analysis.core.models import FetchResult, NewsItem
from fin_analysis.news import NewsService


def news(title: str = "Apple beats estimates", url: str = "https://example.com/1") -> NewsItem:
    return NewsItem(title=title, content="", url=url, source="Test", publish_time=datetime.now(timezone.utc))



def fetched(*items: NewsItem, incomplete_dates: list[str] | None = None) -> FetchResult:
    return FetchResult(list(items), incomplete_dates or [])


class ServiceTestCase(unittest.TestCase):
    keys = {"ALPHA_VANTAGE_API_KEY": "av-key", "FINNHUB_API_KEY": "fh-key"}

    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        config = self.home / "config.json"
        config.write_text(json.dumps({"stocks": ["AAPL"], "analysis": {"use_finbert": False},
                                      "news_providers": ["alpha_vantage", "finnhub"]}), encoding="utf-8")

        env = {**self.keys, "FIN_ANALYSIS_HOME": tmp.name}
        self.start(patch.dict(os.environ, env))
        self.start(patch("fin_analysis.keys.load_dotenv"))  # ignore a developer's own .env
        self.alpha_vantage = Mock(return_value=fetched())
        self.finnhub = Mock(return_value=fetched())
        self.start(patch.dict(collector.FETCHERS, {"alpha_vantage": self.alpha_vantage, "finnhub": self.finnhub}))
        self.profile = Mock(return_value={"name": "Apple Inc.", "currency": "USD"})
        self.start(patch.object(finnhub, "fetch_profile", self.profile))
        self.context = load_context()
        self.service = NewsService(self.context)

    def start(self, patcher) -> None:
        patcher.start()
        self.addCleanup(patcher.stop)
