from __future__ import annotations

import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fin_analysis.core.db import Database
from fin_analysis.core.models import NewsItem
from fin_analysis.errors import FinAnalysisError


def item(title: str = "t", url: str = "https://example.com/1", **kwargs) -> NewsItem:
    return NewsItem(
        title=title, content="c", url=url, source="s",
        publish_time=kwargs.pop("publish_time", datetime.now(timezone.utc)), **kwargs,
    )


class NewsDatabaseTests(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = str(Path(tmp.name) / "news.db")

    def test_same_article_is_kept_for_each_symbol(self) -> None:
        db = Database(self.path)
        article = item()
        db.save_news("AAPL", article)
        db.save_news("MSFT", article)
        db.save_news("AAPL", article)
        self.assertEqual(len(db.get_recent_news("AAPL")), 1)
        self.assertEqual(len(db.get_recent_news("MSFT")), 1)

    def test_articles_without_url_do_not_overwrite_each_other(self) -> None:
        db = Database(self.path)
        db.save_news("AAPL", item("one", url=""))
        db.save_news("AAPL", item("two", url=""))
        self.assertEqual(len(db.get_recent_news("AAPL")), 2)

    def test_symbol_is_case_insensitive_and_validated(self) -> None:
        db = Database(self.path)
        db.save_news(" msft ", item())
        self.assertEqual(len(db.get_recent_news("MSFT")), 1)
        self.assertEqual(len(db.get_recent_news("msft")), 1)
        with self.assertRaises(FinAnalysisError) as ctx:
            db.get_recent_news("not a symbol")
        self.assertEqual(ctx.exception.code, "BAD_INPUT")

    def test_times_are_compared_in_utc(self) -> None:
        db = Database(self.path)
        zone = timezone(timedelta(hours=8))
        now = datetime.now(timezone.utc)
        db.save_news("AAPL", item("in", "u1", publish_time=(now - timedelta(hours=23)).astimezone(zone)))
        db.save_news("AAPL", item("out", "u2", publish_time=(now - timedelta(hours=25)).astimezone(zone)))
        self.assertEqual([n["title"] for n in db.get_recent_news("AAPL", 1)], ["in"])

    def test_migrates_old_schema_without_losing_data(self) -> None:
        with closing(sqlite3.connect(self.path)) as conn:
            conn.executescript(
                """
                CREATE TABLE news (id INTEGER PRIMARY KEY AUTOINCREMENT, stock_symbol TEXT NOT NULL,
                    title TEXT NOT NULL, content TEXT, url TEXT UNIQUE, source TEXT, publish_time DATETIME,
                    sentiment_score REAL, sentiment_label TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
                CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT, updated_at DATETIME);
                INSERT INTO settings VALUES ('finnhub_api_key', 'secret', NULL);
                INSERT INTO news (stock_symbol, title, url, publish_time)
                    VALUES ('aapl', 'old', 'https://example.com/1', datetime('now'));
                """
            )
        db = Database(self.path)
        db.save_news("MSFT", item())
        self.assertEqual([n["title"] for n in db.get_recent_news("AAPL")], ["old"])
        self.assertEqual(db.get_setting("finnhub_api_key"), "secret")

    def test_upgrades_version_1(self) -> None:
        with closing(sqlite3.connect(self.path)) as conn:
            conn.executescript(
                """
                CREATE TABLE news (id INTEGER PRIMARY KEY AUTOINCREMENT, stock_symbol TEXT NOT NULL,
                    title TEXT NOT NULL, content TEXT, url TEXT, source TEXT, publish_time DATETIME,
                    sentiment_score REAL, sentiment_label TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
                CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT, updated_at DATETIME);
                CREATE TABLE collections (stock_symbol TEXT NOT NULL, provider TEXT NOT NULL,
                    window_days INTEGER NOT NULL, collected_at DATETIME NOT NULL, PRIMARY KEY (stock_symbol, provider));
                INSERT INTO collections VALUES ('AAPL', 'finnhub', 7, '2026-01-01 00:00:00');
                INSERT INTO news (stock_symbol, title, publish_time) VALUES ('AAPL', 'kept', datetime('now'));
                PRAGMA user_version = 1;
                """
            )
        db = Database(self.path)
        self.assertEqual([n["title"] for n in db.get_recent_news("AAPL")], ["kept"])
        # Version 1 never recorded gaps, so its fetches must not be trusted as complete.
        self.assertIsNone(db.get_collection("AAPL", "finnhub"))

    def test_upgrade_from_version_2_keeps_company_names(self) -> None:
        with closing(sqlite3.connect(self.path)) as conn:
            conn.executescript(
                """
                CREATE TABLE companies (stock_symbol TEXT PRIMARY KEY, name TEXT);
                INSERT INTO companies VALUES ('AAPL', 'Apple Inc.');
                PRAGMA user_version = 2;
                """
            )
        self.assertEqual(Database(self.path).get_cached("profile", "AAPL")["payload"], {"name": "Apple Inc."})


if __name__ == "__main__":
    unittest.main()
