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
        conn.commit()
        conn.close()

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
                    getattr(news, "title", news.get("title")),
                    getattr(news, "content", news.get("content")),
                    getattr(news, "url", news.get("url")),
                    getattr(news, "source", news.get("source")),
                    getattr(news, "publish_time", news.get("publish_time")),
                    getattr(news, "sentiment_score", news.get("sentiment_score")),
                    getattr(news, "sentiment_label", news.get("sentiment_label")),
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

