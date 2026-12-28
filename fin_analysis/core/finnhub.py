"""Finnhub client.

An empty news result always means the provider answered and had no news; failures
raise FinAnalysisError.
"""

from __future__ import annotations

import logging
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from ..errors import FinAnalysisError
from .http import get_json
from .models import FetchResult, NewsItem
from .text import clean_text
from .times import dates_between, utc_now

logger = logging.getLogger(__name__)

BASE_URL = "https://finnhub.io/api/v1/"
# Finnhub silently keeps only the newest ~250 articles (247-250 observed) of a request.
NEWS_PAGE_FULL = 240
NEWS_MAX_PAGES = 40  # the free tier allows 60 requests per minute
QUARTERS_KEPT = 12
CALENDAR_DAYS_BACK = 30  # as far back as the free tier goes
CALENDAR_DAYS_AHEAD = 120


def _get(path: str, api_key: str, **params: Any) -> Any:
    return get_json("Finnhub", BASE_URL + path, params, headers={"X-Finnhub-Token": api_key})


def _parse_news(data: List[Dict[str, Any]]) -> List[NewsItem]:
    items: List[NewsItem] = []
    for raw in data:
        if not raw.get("datetime"):
            logger.warning("Finnhub: dropped an article without a valid publish time")
            continue
        items.append(NewsItem(
            title=clean_text(raw.get("headline")),
            content=clean_text(raw.get("summary")),
            url=raw.get("url", ""),
            publish_time=datetime.fromtimestamp(raw["datetime"], tz=timezone.utc),
            source=raw.get("source", "Finnhub"),
        ))
    return items


def _fetch_news_page(symbol: str, api_key: str, first: date, last: date) -> List[Dict[str, Any]]:
    data = _get("company-news", api_key, symbol=symbol, **{"from": first.isoformat(), "to": last.isoformat()})
    if not isinstance(data, list):
        raise FinAnalysisError("Finnhub returned an unexpected response.", "PROVIDER_ERROR")
    return data


def fetch_news(symbol: str, api_key: str, days: int) -> FetchResult:
    """Page backwards in time until a page is no longer full.

    A single day can exceed the page size; the rest of that day is unreachable, so it
    is reported as incomplete. A failure after the first page keeps what was fetched.
    """
    last = utc_now().date()
    first = last - timedelta(days=days)
    found: Dict[Any, NewsItem] = {}
    incomplete: List[str] = []

    for page in range(NEWS_MAX_PAGES + 1):
        if last < first:
            break
        if page == NEWS_MAX_PAGES:
            incomplete += dates_between(first, last)
            break
        try:
            data = _fetch_news_page(symbol, api_key, first, last)
        except FinAnalysisError as e:
            if page == 0:
                raise
            logger.warning("Finnhub: stopped paging %s early: %s", symbol, e)
            incomplete += dates_between(first, last)
            break
        items = _parse_news(data)
        found.update({item.url or (item.title, item.publish_time): item for item in items})
        if len(data) < NEWS_PAGE_FULL or not items:
            break
        oldest = min(item.publish_time for item in items).date()
        if oldest >= last:  # one full day: skip past it, or we would request it forever
            incomplete.append(last.isoformat())
            last -= timedelta(days=1)
        else:
            last = oldest
    return FetchResult(list(found.values()), sorted(set(incomplete)))


def _expect(data: Any, kind: type, what: str) -> Any:
    if not isinstance(data, kind):
        raise FinAnalysisError(f"Finnhub returned an unexpected {what} response.", "PROVIDER_ERROR")
    return data


def _no_data(symbol: str, what: str) -> FinAnalysisError:
    return FinAnalysisError(f"Finnhub has no {what} for {symbol}. The symbol may be wrong or not covered.", "NO_DATA")


def fetch_profile(symbol: str, api_key: str) -> Dict[str, Optional[str]]:
    """Every field is None for unknown symbols and funds."""
    data = _expect(_get("stock/profile2", api_key, symbol=symbol), dict, "profile")
    return {
        "name": data.get("name") or None,
        "currency": data.get("currency") or None,
        "estimate_currency": data.get("estimateCurrency") or None,
        "industry": data.get("finnhubIndustry") or None,
    }


def fetch_quote(symbol: str, api_key: str) -> Dict[str, Any]:
    data = _expect(_get("quote", api_key, symbol=symbol), dict, "quote")
    if not data.get("c") or not data.get("t"):  # unknown symbols come back as a price of 0
        raise _no_data(symbol, "quote")
    return {
        "price": data["c"],
        "change": data.get("d"),
        "change_percent": data.get("dp"),
        "day_open": data.get("o"),
        "day_high": data.get("h"),
        "day_low": data.get("l"),
        "previous_close": data.get("pc"),
        "as_of": datetime.fromtimestamp(data["t"], tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }


def fetch_market_status(exchange: str, api_key: str) -> Dict[str, Any]:
    data = _expect(_get("stock/market-status", api_key, exchange=exchange), dict, "market status")
    if not isinstance(data.get("isOpen"), bool):
        raise FinAnalysisError("Finnhub returned an unexpected market status response.", "PROVIDER_ERROR")
    return {"is_open": data["isOpen"], "session": data.get("session"), "holiday": data.get("holiday")}


def fetch_fundamentals(symbol: str, api_key: str) -> Dict[str, Any]:
    """Return raw metrics and quarterly series, the latter cut to recent years."""
    data = _expect(_get("stock/metric", api_key, symbol=symbol, metric="all"), dict, "metrics")
    metric = _expect(data.get("metric"), dict, "metrics")
    if not metric:
        raise _no_data(symbol, "fundamentals")
    quarterly = (data.get("series") or {}).get("quarterly") or {}
    return {
        "metric": metric,
        "quarterly": {name: points[:QUARTERS_KEPT] for name, points in quarterly.items()},
    }


def fetch_earnings(symbol: str, api_key: str) -> Dict[str, Any]:
    """Return recent EPS surprises and calendar entries around today."""
    surprises = _expect(_get("stock/earnings", api_key, symbol=symbol), list, "earnings")
    today = utc_now().date()
    window = {
        "from": (today - timedelta(days=CALENDAR_DAYS_BACK)).isoformat(),
        "to": (today + timedelta(days=CALENDAR_DAYS_AHEAD)).isoformat(),
    }
    data = _expect(_get("calendar/earnings", api_key, symbol=symbol, **window), dict, "earnings calendar")
    calendar = data.get("earningsCalendar") or []
    if not surprises and not calendar:
        raise _no_data(symbol, "earnings")
    return {"surprises": surprises, "calendar": calendar}
