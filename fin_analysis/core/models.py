from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import List


@dataclass
class NewsItem:
    title: str
    content: str
    url: str
    publish_time: datetime
    source: str
    sentiment_score: float = 0.0
    sentiment_label: str = "neutral"


@dataclass(frozen=True)
class FetchResult:
    items: List[NewsItem]
    # UTC dates (YYYY-MM-DD) for which the provider withheld some articles.
    incomplete_dates: List[str] = field(default_factory=list)

