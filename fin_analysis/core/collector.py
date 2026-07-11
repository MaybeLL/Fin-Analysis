from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any, Dict, List

import requests

from .analyzer import NewsAnalyzer
from .db import NewsDatabase
from .models import NewsItem
from ..paths import default_model_cache_dir


class NewsCollector:
    def __init__(self, config: Dict[str, Any] | None = None, db_path: str | None = None):
        self.config = config or {}
        analysis = self.config.get("analysis", {})
        use_finbert = analysis.get("use_finbert", True)
        cache_dir = analysis.get("model_cache_dir") or default_model_cache_dir()
        self.analyzer = NewsAnalyzer(use_finbert=use_finbert, cache_dir=cache_dir)
        self.database = NewsDatabase(db_path)

    def fetch_alpha_vantage_news(self, symbol: str, api_key: str) -> List[NewsItem]:
        url = "https://www.alphavantage.co/query"
        params = {"function": "NEWS_SENTIMENT", "tickers": symbol, "apikey": api_key, "limit": 50}
        news_items: List[NewsItem] = []
        try:
            resp = requests.get(url, params=params, timeout=30)
            data = resp.json()
            if "feed" in data:
                for item in data["feed"]:
                    try:
                        publish_time = datetime.strptime(item.get("time_published", ""), "%Y%m%dT%H%M%S")
                    except Exception:
                        publish_time = datetime.now()
                    ni = NewsItem(
                        title=item.get("title", ""),
                        content=item.get("summary", ""),
                        url=item.get("url", ""),
                        publish_time=publish_time,
                        source=item.get("source", "Alpha Vantage"),
                    )
                    score, label = self.analyzer.analyze_sentiment(ni.title + " " + ni.content)
                    ni.sentiment_score = score
                    ni.sentiment_label = label
                    news_items.append(ni)
        except Exception:
            pass
        return news_items

    def fetch_finnhub_news(self, symbol: str, api_key: str) -> List[NewsItem]:
        url = "https://finnhub.io/api/v1/company-news"
        from_date = (datetime.now() - timedelta(days=7)).strftime("%Y-%m-%d")
        to_date = datetime.now().strftime("%Y-%m-%d")
        params = {"symbol": symbol, "from": from_date, "to": to_date, "token": api_key}
        news_items: List[NewsItem] = []
        try:
            resp = requests.get(url, params=params, timeout=30)
            data = resp.json()
            for item in data:
                ni = NewsItem(
                    title=item.get("headline", ""),
                    content=item.get("summary", ""),
                    url=item.get("url", ""),
                    publish_time=datetime.fromtimestamp(item.get("datetime", 0)),
                    source=item.get("source", "Finnhub"),
                )
                score, label = self.analyzer.analyze_sentiment(ni.title + " " + ni.content)
                ni.sentiment_score = score
                ni.sentiment_label = label
                news_items.append(ni)
        except Exception:
            pass
        return news_items

