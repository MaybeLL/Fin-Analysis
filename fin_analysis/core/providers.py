"""News provider clients.

Each fetcher returns parsed items or raises FinAnalysisError. An empty list always
means the provider answered and had no news. Error messages never contain the API
key: Alpha Vantage echoes it in responses and requests puts URLs in exceptions.
"""

from __future__ import annotations

import html
import logging
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

import requests

from ..errors import FinAnalysisError
from .models import FetchResult, NewsItem
from .times import utc_now

logger = logging.getLogger(__name__)

TIMEOUT_SECONDS = 30
ALPHA_VANTAGE_URL = "https://www.alphavantage.co/query"
ALPHA_VANTAGE_LIMIT = 1000
FINNHUB_NEWS_URL = "https://finnhub.io/api/v1/company-news"
FINNHUB_PROFILE_URL = "https://finnhub.io/api/v1/stock/profile2"
# Finnhub silently keeps only the newest ~250 articles (247-250 observed) of a request.
FINNHUB_PAGE_FULL = 240
FINNHUB_MAX_PAGES = 40  # the free tier allows 60 requests per minute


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


def _text(value: Optional[str]) -> str:
    return html.unescape(value or "").strip()


def _dates_between(first: date, last: date) -> List[str]:
    return [(first + timedelta(days=i)).isoformat() for i in range((last - first).days + 1)]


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


def fetch_alpha_vantage(symbol: str, api_key: str, days: int) -> FetchResult:
    since = utc_now() - timedelta(days=days)
    params = {
        "function": "NEWS_SENTIMENT",
        "tickers": symbol,
        "time_from": since.strftime("%Y%m%dT%H%M"),
        "sort": "LATEST",
        "limit": ALPHA_VANTAGE_LIMIT,
        "apikey": api_key,
    }
    data = _get_json("Alpha Vantage", ALPHA_VANTAGE_URL, params)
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
            title=_text(raw.get("title")),
            content=_text(raw.get("summary")),
            url=raw.get("url", ""),
            publish_time=published.replace(tzinfo=timezone.utc),
            source=raw.get("source", "Alpha Vantage"),
        ))
    if len(data["feed"]) < ALPHA_VANTAGE_LIMIT or not items:
        return FetchResult(items)
    oldest = min(item.publish_time for item in items).date()
    return FetchResult(items, _dates_between(since.date(), oldest))


def _parse_finnhub(data: List[Dict[str, Any]]) -> List[NewsItem]:
    items: List[NewsItem] = []
    for raw in data:
        if not raw.get("datetime"):
            logger.warning("Finnhub: dropped an article without a valid publish time")
            continue
        items.append(NewsItem(
            title=_text(raw.get("headline")),
            content=_text(raw.get("summary")),
            url=raw.get("url", ""),
            publish_time=datetime.fromtimestamp(raw["datetime"], tz=timezone.utc),
            source=raw.get("source", "Finnhub"),
        ))
    return items


def _fetch_finnhub_page(symbol: str, api_key: str, first: date, last: date) -> List[Dict[str, Any]]:
    params = {"symbol": symbol, "from": first.isoformat(), "to": last.isoformat()}
    data = _get_json("Finnhub", FINNHUB_NEWS_URL, params, headers={"X-Finnhub-Token": api_key})
    if not isinstance(data, list):
        raise FinAnalysisError("Finnhub returned an unexpected response.", "PROVIDER_ERROR")
    return data


def fetch_finnhub(symbol: str, api_key: str, days: int) -> FetchResult:
    """Page backwards in time until a page is no longer full.

    A single day can exceed the page size; the rest of that day is unreachable, so it
    is reported as incomplete. A failure after the first page keeps what was fetched.
    """
    last = utc_now().date()
    first = last - timedelta(days=days)
    found: Dict[Any, NewsItem] = {}
    incomplete: List[str] = []

    for page in range(FINNHUB_MAX_PAGES + 1):
        if last < first:
            break
        if page == FINNHUB_MAX_PAGES:
            incomplete += _dates_between(first, last)
            break
        try:
            data = _fetch_finnhub_page(symbol, api_key, first, last)
        except FinAnalysisError as e:
            if page == 0:
                raise
            logger.warning("Finnhub: stopped paging %s early: %s", symbol, e)
            incomplete += _dates_between(first, last)
            break
        items = _parse_finnhub(data)
        found.update({item.url or (item.title, item.publish_time): item for item in items})
        if len(data) < FINNHUB_PAGE_FULL or not items:
            break
        oldest = min(item.publish_time for item in items).date()
        if oldest >= last:  # one full day: skip past it, or we would request it forever
            incomplete.append(last.isoformat())
            last -= timedelta(days=1)
        else:
            last = oldest
    return FetchResult(list(found.values()), sorted(set(incomplete)))


def fetch_company_name(symbol: str, api_key: str) -> Optional[str]:
    """Return the company's legal name, or None for unknown symbols and funds."""
    data = _get_json("Finnhub", FINNHUB_PROFILE_URL, {"symbol": symbol}, headers={"X-Finnhub-Token": api_key})
    return (data.get("name") or None) if isinstance(data, dict) else None
