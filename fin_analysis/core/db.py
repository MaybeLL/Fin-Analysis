from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import timedelta
from typing import Any, Dict, Iterable, Iterator, List, Optional

from ..paths import default_db_path
from .models import NewsItem
from .validation import normalize_symbol
from .times import to_db, utc_now

SCHEMA_VERSION = 3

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
        incomplete_dates TEXT NOT NULL,
        PRIMARY KEY (stock_symbol, provider)
    )
"""
# Latest response per kind of market data, stored as JSON.
_CREATE_CACHE = """
    CREATE TABLE cache (
        kind TEXT NOT NULL,
        stock_symbol TEXT NOT NULL,
        payload TEXT NOT NULL,
        fetched_at DATETIME NOT NULL,
        PRIMARY KEY (kind, stock_symbol)
    )
"""
# Version 2 stored only names; dating them in the past gets the full profile fetched soon.
_COPY_COMPANIES = """
    INSERT INTO cache (kind, stock_symbol, payload, fetched_at)
    SELECT 'profile', stock_symbol, json_object('name', name), '2000-01-01 00:00:00' FROM companies
"""
_COPY_OLD_NEWS = """
    INSERT OR REPLACE INTO news
        (stock_symbol, title, content, url, source, publish_time, sentiment_score, sentiment_label, created_at)
    SELECT UPPER(TRIM(stock_symbol)), title, content, url, source, publish_time,
           sentiment_score, sentiment_label, created_at
    FROM news_old ORDER BY id
"""


class Database:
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
            version = self._version(conn)
            if version == 0:
                self._create_news(conn)
            if version < 2:
                # Version 1 did not record gaps; dropping its log only forces a refetch.
                conn.execute("DROP TABLE IF EXISTS collections")
                conn.execute(_CREATE_COLLECTIONS)
            conn.execute(_CREATE_CACHE)
            if version == 2:
                conn.execute(_COPY_COMPANIES)
                conn.execute("DROP TABLE companies")
            conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")

    @staticmethod
    def _create_news(conn: sqlite3.Connection) -> None:
        """Create the news tables, carrying over rows from the unversioned schema."""
        has_old_news = conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'news'").fetchone()
        if has_old_news:
            conn.execute("ALTER TABLE news RENAME TO news_old")
        conn.execute(_CREATE_NEWS)
        conn.execute(_CREATE_NEWS_INDEX)
        conn.execute(_CREATE_SETTINGS)
        if has_old_news:
            conn.execute(_COPY_OLD_NEWS)
            conn.execute("DROP TABLE news_old")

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
        self.save_many(stock_symbol, [news])

    def save_many(self, stock_symbol: str, items: Iterable[NewsItem]) -> None:
        symbol = normalize_symbol(stock_symbol)
        rows = [
            (symbol, n.title, n.content, n.url, n.source, to_db(n.publish_time), n.sentiment_score, n.sentiment_label)
            for n in items
        ]
        with self._transaction() as conn:
            conn.executemany(
                """
                INSERT OR REPLACE INTO news
                (stock_symbol, title, content, url, source, publish_time, sentiment_score, sentiment_label)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                rows,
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

    def record_collection(
        self, stock_symbol: str, provider: str, window_days: int, incomplete_dates: List[str]
    ) -> str:
        """Remember a successful fetch and return its timestamp."""
        collected_at = to_db(utc_now())
        with self._transaction() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO collections "
                "(stock_symbol, provider, window_days, collected_at, incomplete_dates) VALUES (?, ?, ?, ?, ?)",
                (normalize_symbol(stock_symbol), provider, window_days, collected_at, json.dumps(incomplete_dates)),
            )
        return collected_at

    def get_collection(self, stock_symbol: str, provider: str) -> Optional[Dict[str, Any]]:
        with self._transaction() as conn:
            row = conn.execute(
                "SELECT window_days, collected_at, incomplete_dates FROM collections "
                "WHERE stock_symbol = ? AND provider = ?",
                (normalize_symbol(stock_symbol), provider),
            ).fetchone()
        return {**dict(row), "incomplete_dates": json.loads(row["incomplete_dates"])} if row else None

    def save_cached(self, kind: str, stock_symbol: str, payload: Dict[str, Any]) -> str:
        """Store the latest payload and return its timestamp."""
        fetched_at = to_db(utc_now())
        with self._transaction() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO cache (kind, stock_symbol, payload, fetched_at) VALUES (?, ?, ?, ?)",
                (kind, normalize_symbol(stock_symbol), json.dumps(payload), fetched_at),
            )
        return fetched_at

    def get_cached(self, kind: str, stock_symbol: str) -> Optional[Dict[str, Any]]:
        with self._transaction() as conn:
            row = conn.execute(
                "SELECT payload, fetched_at FROM cache WHERE kind = ? AND stock_symbol = ?",
                (kind, normalize_symbol(stock_symbol)),
            ).fetchone()
        return {"payload": json.loads(row["payload"]), "fetched_at": row["fetched_at"]} if row else None
