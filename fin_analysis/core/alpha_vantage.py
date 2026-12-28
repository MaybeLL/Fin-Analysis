"""Alpha Vantage client.

An empty result always means the provider answered and had no news; failures raise
FinAnalysisError. Alpha Vantage echoes the API key in responses, so it is redacted.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any, List

from ..errors import FinAnalysisError
from .http import get_json
from .models import FetchResult, NewsItem
from .text import clean_text
from .times import dates_between, utc_now

logger = logging.getLogger(__name__)

ALPHA_VANTAGE_URL = "https://www.alphavantage.co/query"
ALPHA_VANTAGE_LIMIT = 1000


def _alpha_vantage_error(data: Any, api_key: str) -> FinAnalysisError:
    """Alpha Vantage reports failures as HTTP 200 with a message in the body."""
    fields = data if isinstance(data, dict) else {}
    message = next((str(fields[k]) for k in ("Information", "Note", "Error Message") if fields.get(k)), "")
    message = message.replace(api_key, "***")
    lowered = message.lower()
    if "premium endpoint" in lowered:
        return FinAnalysisError("Alpha Vantage: news requires a paid plan.", "PLAN_REQUIRED")
    if "rate limit" in lowered or "requests per" in lowered or "call frequency" in lowered:
        code = "RATE_LIMITED"
    elif "apikey" in lowered or "api key" in lowered:
        code = "INVALID_API_KEY"
    else:
        code = "PROVIDER_ERROR"
    return FinAnalysisError(f"Alpha Vantage: {message or 'unexpected response'}", code)


def fetch_news(symbol: str, api_key: str, days: int) -> FetchResult:
    since = utc_now() - timedelta(days=days)
    params = {
        "function": "NEWS_SENTIMENT",
        "tickers": symbol,
        "time_from": since.strftime("%Y%m%dT%H%M"),
        "sort": "LATEST",
        "limit": ALPHA_VANTAGE_LIMIT,
        "apikey": api_key,
    }
    data = get_json("Alpha Vantage", ALPHA_VANTAGE_URL, params)
    if not isinstance(data, dict) or not isinstance(data.get("feed"), list):
        if isinstance(data, dict) and "no articles found" in str(data.get("Information", "")).lower():
            return FetchResult([])
        raise _alpha_vantage_error(data, api_key)

    items: List[NewsItem] = []
    for raw in data["feed"]:
        try:
            published = datetime.strptime(raw.get("time_published", ""), "%Y%m%dT%H%M%S")
        except ValueError:
            logger.warning("Alpha Vantage: dropped an article without a valid publish time")
            continue
        items.append(NewsItem(
            title=clean_text(raw.get("title")),
            content=clean_text(raw.get("summary")),
            url=raw.get("url", ""),
            publish_time=published.replace(tzinfo=timezone.utc),
            source=raw.get("source", "Alpha Vantage"),
        ))
    if len(data["feed"]) < ALPHA_VANTAGE_LIMIT or not items:
        return FetchResult(items)
    oldest = min(item.publish_time for item in items).date()
    return FetchResult(items, dates_between(since.date(), oldest))
