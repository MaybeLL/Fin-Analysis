from __future__ import annotations

import json
import time
from typing import Any, Dict, List, Optional

import schedule

from . import keys
from .core.collector import NewsCollector
from .core.db import NewsDatabase
from .paths import default_config_path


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

    def collect_news_for_stock(self, symbol: str) -> List[Any]:
        collector = self._ensure_collector()
        all_news: List[Any] = []
        cfg = self.config
        if cfg["api_keys"].get("alpha_vantage") and cfg["api_keys"]["alpha_vantage"] != "YOUR_ALPHA_VANTAGE_API_KEY":
            all_news.extend(collector.fetch_alpha_vantage_news(symbol, cfg["api_keys"]["alpha_vantage"]))
        if cfg["api_keys"].get("finnhub") and cfg["api_keys"]["finnhub"] != "YOUR_FINNHUB_API_KEY":
            all_news.extend(collector.fetch_finnhub_news(symbol, cfg["api_keys"]["finnhub"]))
        for n in all_news:
            collector.database.save_news(symbol, n)
        return all_news

    def run_collection_cycle(self):
        self.collector = NewsCollector(self.config, db_path=self.db_path)
        self.collector.analyzer.set_analysis_method(self._analysis_method)
        for sym in self.config.get("stocks", []):
            self.collect_news_for_stock(sym)
            time.sleep(1)

    # Backwards-compatible alias used by the CLI and stdio agent.
    def run_once(self):
        return self.run_collection_cycle()

    def generate_analysis_report(self, symbol: str, days: int = 7) -> Dict[str, Any]:
        db = NewsDatabase(self.db_path)
        recent_news = db.get_recent_news(symbol, days)
        if not recent_news:
            return {"error": f"没有找到 {symbol} 最近 {days} 天的新闻"}
        total_news = len(recent_news)
        positive_news = len([n for n in recent_news if n["sentiment_label"] == "positive"])
        negative_news = len([n for n in recent_news if n["sentiment_label"] == "negative"])
        neutral_news = total_news - positive_news - negative_news
        avg_sentiment = sum(n["sentiment_score"] for n in recent_news) / total_news
        return {
            "symbol": symbol,
            "period_days": days,
            "total_news": total_news,
            "sentiment_distribution": {
                "positive": positive_news,
                "negative": negative_news,
                "neutral": neutral_news,
            },
            "average_sentiment_score": round(avg_sentiment, 3),
            "overall_sentiment": "positive" if avg_sentiment > 0.1 else "negative" if avg_sentiment < -0.1 else "neutral",
            "recent_headlines": [n["title"] for n in recent_news[:5]],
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

