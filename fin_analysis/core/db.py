from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional

from ..paths import default_db_path


class NewsDatabase:
    def __init__(self, db_path: Optional[str] = None):
        self.db_path = db_path or default_db_path()
        self.init_database()

    def init_database(self):
        conn = sqlite3.connect(self.db_path)
        cursor = conn.cursor()
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS news (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                stock_symbol TEXT NOT NULL,
                title TEXT NOT NULL,
                content TEXT,
                url TEXT UNIQUE,
                source TEXT,
                publish_time DATETIME,
                sentiment_score REAL,
                sentiment_label TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        conn.commit()
        conn.close()

    def get_setting(self, key: str) -> Optional[str]:
        conn = sqlite3.connect(self.db_path)
        try:
            cursor = conn.cursor()
            cursor.execute("SELECT value FROM settings WHERE key = ?", (key,))
            row = cursor.fetchone()
            return row[0] if row else None
        finally:
            conn.close()

    def set_setting(self, key: str, value: str) -> None:
        conn = sqlite3.connect(self.db_path)
        try:
            cursor = conn.cursor()
            cursor.execute(
                """
                INSERT INTO settings (key, value, updated_at)
                VALUES (?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
                """,
                (key, value),
            )
            conn.commit()
        finally:
            conn.close()

    def get_all_settings(self) -> Dict[str, str]:
        conn = sqlite3.connect(self.db_path)
        try:
            cursor = conn.cursor()
            cursor.execute("SELECT key, value FROM settings")
            return {k: v for k, v in cursor.fetchall()}
        finally:
            conn.close()

    @staticmethod
    def _field(news: Dict[str, Any] | Any, name: str) -> Any:
        """Read a field from either a NewsItem (attributes) or a dict."""
        if isinstance(news, dict):
            return news.get(name)
        return getattr(news, name, None)

    def save_news(self, stock_symbol: str, news: Dict[str, Any] | Any):
        conn = sqlite3.connect(self.db_path)
        cursor = conn.cursor()
        try:
            cursor.execute(
                """
                INSERT OR REPLACE INTO news
                (stock_symbol, title, content, url, source, publish_time, sentiment_score, sentiment_label)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    stock_symbol,
                    self._field(news, "title"),
                    self._field(news, "content"),
                    self._field(news, "url"),
                    self._field(news, "source"),
                    self._field(news, "publish_time"),
                    self._field(news, "sentiment_score"),
                    self._field(news, "sentiment_label"),
                ),
            )
            conn.commit()
        finally:
            conn.close()

    def get_recent_news(self, stock_symbol: str, days: int = 7) -> List[Dict[str, Any]]:
        conn = sqlite3.connect(self.db_path)
        cursor = conn.cursor()
        start_date = datetime.now() - timedelta(days=days)
        cursor.execute(
            """
            SELECT * FROM news
            WHERE stock_symbol = ? AND publish_time >= ?
            ORDER BY publish_time DESC
            """,
            (stock_symbol, start_date),
        )
        columns = [d[0] for d in cursor.description]
        results = [dict(zip(columns, row)) for row in cursor.fetchall()]
        conn.close()
        return results

