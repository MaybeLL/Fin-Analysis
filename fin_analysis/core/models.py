from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime


@dataclass
class NewsItem:
    title: str
    content: str
    url: str
    publish_time: datetime
    source: str
    sentiment_score: float = 0.0
    sentiment_label: str = "neutral"

