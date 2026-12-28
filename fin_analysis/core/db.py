from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from datetime import timedelta
from typing import Any, Dict, Iterator, List, Optional

from ..paths import default_db_path
from .models import NewsItem
from .symbols import normalize_symbol
from .times import to_db, utc_now

SCHEMA_VERSION = 1

_CREATE_NEWS = """
    CREATE TABLE news (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        stock_symbol TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT,
        url TEXT,
        source TEXT,
        publish_time DATETIME,
        sentiment_score REAL,
        sentiment_label TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
"""
# One row per article *per symbol*; articles without a URL are identified by title and time.
_CREATE_NEWS_INDEX = """
    CREATE UNIQUE INDEX news_identity
    ON news (stock_symbol, COALESCE(NULLIF(url, ''), title || '|' || publish_time))
"""
_CREATE_SETTINGS = """
    CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
"""
# Last successful fetch, which tells "no news" apart from "never fetched".
_CREATE_COLLECTIONS = """
    CREATE TABLE collections (
        stock_symbol TEXT NOT NULL,
        provider TEXT NOT NULL,
        window_days INTEGER NOT NULL,
        collected_at DATETIME NOT NULL,
        PRIMARY KEY (stock_symbol, provider)
    )
"""
_COPY_OLD_NEWS = """
    INSERT OR REPLACE INTO news
        (stock_symbol, title, content, url, source, publish_time, sentiment_score, sentiment_label, created_at)
    SELECT UPPER(TRIM(stock_symbol)), title, content, url, source, publish_time,
           sentiment_score, sentiment_label, created_at
    FROM news_old ORDER BY id
"""


class NewsDatabase:
    def __init__(self, db_path: Optional[str] = None):
        self.db_path = db_path or default_db_path()
        self.init_database()

    @contextmanager
    def _transaction(self) -> Iterator[sqlite3.Connection]:
        """Commit on success, roll back on error, and always close."""
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        try:
            with conn:
                yield conn
        finally:
            conn.close()

    def init_database(self) -> None:
        with self._transaction() as conn:
            if self._version(conn) >= SCHEMA_VERSION:
                return
            conn.execute("BEGIN IMMEDIATE")
            if self._version(conn) >= SCHEMA_VERSION:  # another process got here first
                return
            has_old_news = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'news'"
            ).fetchone()
            if has_old_news:
                conn.execute("ALTER TABLE news RENAME TO news_old")
            conn.execute(_CREATE_NEWS)
            conn.execute(_CREATE_NEWS_INDEX)
            conn.execute(_CREATE_SETTINGS)
            conn.execute(_CREATE_COLLECTIONS)
            if has_old_news:
                conn.execute(_COPY_OLD_NEWS)
                conn.execute("DROP TABLE news_old")
            conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")

    @staticmethod
    def _version(conn: sqlite3.Connection) -> int:
        return conn.execute("PRAGMA user_version").fetchone()[0]

    def get_setting(self, key: str) -> Optional[str]:
        with self._transaction() as conn:
            row = conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
        return row["value"] if row else None

    def set_setting(self, key: str, value: str) -> None:
        with self._transaction() as conn:
            conn.execute(
                """
                INSERT INTO settings (key, value, updated_at)
                VALUES (?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
                """,
                (key, value),
            )

    def get_all_settings(self) -> Dict[str, str]:
        with self._transaction() as conn:
            return {row["key"]: row["value"] for row in conn.execute("SELECT key, value FROM settings")}

    def save_news(self, stock_symbol: str, news: NewsItem) -> None:
        with self._transaction() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO news
                (stock_symbol, title, content, url, source, publish_time, sentiment_score, sentiment_label)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    normalize_symbol(stock_symbol),
                    news.title,
                    news.content,
                    news.url,
                    news.source,
                    to_db(news.publish_time),
                    news.sentiment_score,
                    news.sentiment_label,
                ),
            )

    def get_recent_news(self, stock_symbol: str, days: int = 7) -> List[Dict[str, Any]]:
        since = to_db(utc_now() - timedelta(days=days))
        with self._transaction() as conn:
            rows = conn.execute(
                """
                SELECT * FROM news
                WHERE stock_symbol = ? AND publish_time >= ?
                ORDER BY publish_time DESC
                """,
                (normalize_symbol(stock_symbol), since),
            ).fetchall()
        return [dict(row) for row in rows]

    def record_collection(self, stock_symbol: str, provider: str, window_days: int) -> str:
        """Remember a successful fetch and return its timestamp."""
        collected_at = to_db(utc_now())
        with self._transaction() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO collections (stock_symbol, provider, window_days, collected_at) "
                "VALUES (?, ?, ?, ?)",
                (normalize_symbol(stock_symbol), provider, window_days, collected_at),
            )
        return collected_at

    def get_collection(self, stock_symbol: str, provider: str) -> Optional[Dict[str, Any]]:
        with self._transaction() as conn:
            row = conn.execute(
                "SELECT window_days, collected_at FROM collections WHERE stock_symbol = ? AND provider = ?",
                (normalize_symbol(stock_symbol), provider),
            ).fetchone()
        return dict(row) if row else None
