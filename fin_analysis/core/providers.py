"""News provider clients.

Each fetcher returns parsed items or raises FinAnalysisError. An empty list always
means the provider answered and had no news. Error messages never contain the API
key: Alpha Vantage echoes it in responses and requests puts URLs in exceptions.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

import requests

from ..errors import FinAnalysisError
from .models import NewsItem
from .times import utc_now

logger = logging.getLogger(__name__)

TIMEOUT_SECONDS = 30
ALPHA_VANTAGE_URL = "https://www.alphavantage.co/query"
ALPHA_VANTAGE_LIMIT = 200
FINNHUB_URL = "https://finnhub.io/api/v1/company-news"


def _get_json(provider: str, url: str, params: Dict[str, Any], headers: Optional[Dict[str, str]] = None) -> Any:
    try:
        resp = requests.get(url, params=params, headers=headers, timeout=TIMEOUT_SECONDS)
    except requests.RequestException as e:
        # "from None": the original message can contain the full URL, key included.
        raise FinAnalysisError(f"{provider} request failed ({type(e).__name__}).", "NETWORK_ERROR") from None
    if resp.status_code == 401:
        raise FinAnalysisError(f"{provider} rejected the API key.", "INVALID_API_KEY")
    if resp.status_code == 429:
        raise FinAnalysisError(f"{provider} rate limit reached.", "RATE_LIMITED")
    if resp.status_code != 200:
        raise FinAnalysisError(f"{provider} returned HTTP {resp.status_code}.", "PROVIDER_ERROR")
    try:
        return resp.json()
    except ValueError:
        raise FinAnalysisError(f"{provider} returned invalid JSON.", "PROVIDER_ERROR") from None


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


def fetch_alpha_vantage(symbol: str, api_key: str, days: int) -> List[NewsItem]:
    params = {
        "function": "NEWS_SENTIMENT",
        "tickers": symbol,
        "time_from": (utc_now() - timedelta(days=days)).strftime("%Y%m%dT%H%M"),
        "sort": "LATEST",
        "limit": ALPHA_VANTAGE_LIMIT,
        "apikey": api_key,
    }
    data = _get_json("Alpha Vantage", ALPHA_VANTAGE_URL, params)
    if not isinstance(data, dict) or not isinstance(data.get("feed"), list):
        if isinstance(data, dict) and "no articles found" in str(data.get("Information", "")).lower():
            return []
        raise _alpha_vantage_error(data, api_key)

    items: List[NewsItem] = []
    for raw in data["feed"]:
        try:
            published = datetime.strptime(raw.get("time_published", ""), "%Y%m%dT%H%M%S")
        except ValueError:
            logger.warning("Alpha Vantage: dropped an article without a valid publish time")
            continue
        items.append(NewsItem(
            title=raw.get("title", ""),
            content=raw.get("summary", ""),
            url=raw.get("url", ""),
            publish_time=published.replace(tzinfo=timezone.utc),
            source=raw.get("source", "Alpha Vantage"),
        ))
    return items


def fetch_finnhub(symbol: str, api_key: str, days: int) -> List[NewsItem]:
    now = utc_now()
    params = {
        "symbol": symbol,
        "from": (now - timedelta(days=days)).strftime("%Y-%m-%d"),
        "to": now.strftime("%Y-%m-%d"),
    }
    data = _get_json("Finnhub", FINNHUB_URL, params, headers={"X-Finnhub-Token": api_key})
    if not isinstance(data, list):
        raise FinAnalysisError("Finnhub returned an unexpected response.", "PROVIDER_ERROR")

    items: List[NewsItem] = []
    for raw in data:
        if not raw.get("datetime"):
            logger.warning("Finnhub: dropped an article without a valid publish time")
            continue
        items.append(NewsItem(
            title=raw.get("headline", ""),
            content=raw.get("summary", ""),
            url=raw.get("url", ""),
            publish_time=datetime.fromtimestamp(raw["datetime"], tz=timezone.utc),
            source=raw.get("source", "Finnhub"),
        ))
    return items
