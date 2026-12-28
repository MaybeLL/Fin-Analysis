"""Alpha Vantage client: price history, and news for paid plans.

An empty news result always means the provider answered and had no news; failures
raise FinAnalysisError. Alpha Vantage echoes the API key in responses, so it is redacted.
"""

from __future__ import annotations

import logging
import random
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from ..errors import FinAnalysisError
from .http import get_json
from .models import FetchResult, NewsItem
from .text import clean_text
from .times import dates_between, utc_now

logger = logging.getLogger(__name__)

ALPHA_VANTAGE_URL = "https://www.alphavantage.co/query"
ALPHA_VANTAGE_LIMIT = 1000
DAILY_BARS = 100  # all the free tier returns
WEEKLY_BARS = 520
BURST_ATTEMPTS = 5
BURST_WAIT_SECONDS = (1.0, 2.5)  # random, so parallel processes do not retry in step
# Daily moves outside this range are checked against the split history.
UNUSUAL_MOVE = (0.82, 1.22)


def _alpha_vantage_error(data: Any, api_key: str) -> FinAnalysisError:
    """Alpha Vantage reports failures as HTTP 200 with a message in the body."""
    fields = data if isinstance(data, dict) else {}
    message = next((str(fields[k]) for k in ("Information", "Note", "Error Message") if fields.get(k)), "")
    message = message.replace(api_key, "***")
    lowered = message.lower()
    if "rate limit" in lowered or "requests per" in lowered or "call frequency" in lowered:
        code = "RATE_LIMITED"
    elif "premium endpoint" in lowered:  # after rate limits, whose message advertises these too
        return FinAnalysisError("Alpha Vantage: this data requires a paid plan.", "PLAN_REQUIRED")
    elif "apikey" in lowered or "api key" in lowered:
        code = "INVALID_API_KEY"
    else:
        code = "PROVIDER_ERROR"
    return FinAnalysisError(f"Alpha Vantage: {message or 'unexpected response'}", code)


def _query(api_key: str, **params: Any) -> Any:
    """Send a request, waiting out the limit of one request per second."""
    for attempt in range(1, BURST_ATTEMPTS + 1):
        data = get_json("Alpha Vantage", ALPHA_VANTAGE_URL, {**params, "apikey": api_key})
        too_fast = isinstance(data, dict) and "request per second" in str(data.get("Information", "")).lower()
        if not too_fast or attempt == BURST_ATTEMPTS:
            break
        time.sleep(random.uniform(*BURST_WAIT_SECONDS) * attempt)
    return data


def fetch_news(symbol: str, api_key: str, days: int) -> FetchResult:
    since = utc_now() - timedelta(days=days)
    params = {
        "function": "NEWS_SENTIMENT",
        "tickers": symbol,
        "time_from": since.strftime("%Y%m%dT%H%M"),
        "sort": "LATEST",
        "limit": ALPHA_VANTAGE_LIMIT,
    }
    data = _query(api_key, **params)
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


def _fetch_series(function: str, field: str, symbol: str, api_key: str) -> List[tuple[str, Dict[str, str]]]:
    """Return (date, bar) pairs, oldest first."""
    data = _query(api_key, function=function, symbol=symbol)
    series = data.get(field) if isinstance(data, dict) else None
    if series:
        return sorted(series.items())
    if isinstance(data, dict) and "invalid api call" in str(data.get("Error Message", "")).lower():
        raise FinAnalysisError(
            f"Alpha Vantage has no price history for {symbol}. The symbol may be wrong or not covered.", "NO_DATA"
        )
    raise _alpha_vantage_error(data, api_key)


def _bar(day: str, raw: Dict[str, str], volume_field: str, factor: float = 1.0) -> Dict[str, Any]:
    prices = {name: round(float(raw[field]) * factor, 4) for name, field in (
        ("open", "1. open"), ("high", "2. high"), ("low", "3. low"), ("close", "4. close"),
    )}
    return {"date": day, **prices, "volume": int(float(raw[volume_field]))}


def fetch_weekly(symbol: str, api_key: str) -> Dict[str, Any]:
    series = _fetch_series("TIME_SERIES_WEEKLY_ADJUSTED", "Weekly Adjusted Time Series", symbol, api_key)
    prices = [
        _bar(day, raw, "6. volume", float(raw["5. adjusted close"]) / float(raw["4. close"]))
        for day, raw in series[-WEEKLY_BARS:]
    ]
    return {"prices": prices, "warnings": []}


def fetch_daily(symbol: str, api_key: str) -> Dict[str, Any]:
    """Daily bars are not adjusted by the provider, so splits are applied here."""
    series = _fetch_series("TIME_SERIES_DAILY", "Time Series (Daily)", symbol, api_key)
    prices = [_bar(day, raw, "5. volume") for day, raw in series[-DAILY_BARS:]]
    low, high = UNUSUAL_MOVE
    if all(low < b["close"] / a["close"] < high for a, b in zip(prices, prices[1:])):
        return {"prices": prices, "warnings": []}  # no split, and one request saved
    try:
        splits = _fetch_splits(symbol, api_key)
    except FinAnalysisError as e:
        logger.warning("Could not look up the splits of %s: %s", symbol, e)
        return {"prices": prices, "warnings": [
            "A large one-day move could be a stock split: the split history was unavailable, so prices are unadjusted."
        ]}
    for day, factor in splits:
        prices = _apply_split(prices, day, factor)
    return {"prices": prices, "warnings": []}


def _fetch_splits(symbol: str, api_key: str) -> List[tuple[str, float]]:
    data = _query(api_key, function="SPLITS", symbol=symbol)
    if not isinstance(data, dict) or not isinstance(data.get("data"), list):
        raise _alpha_vantage_error(data, api_key)
    return [(s["effective_date"], float(s["split_factor"])) for s in data["data"]]


def _apply_split(prices: List[Dict[str, Any]], day: str, factor: float) -> List[Dict[str, Any]]:
    before: Optional[Dict[str, Any]] = next((p for p in reversed(prices) if p["date"] < day), None)
    after = next((p for p in prices if p["date"] >= day), None)
    # Adjust only if the price really moved by the factor, in case the provider already did.
    if not before or not after or not 0.7 < before["close"] / after["close"] / factor < 1.4:
        return prices
    return [
        p if p["date"] >= day else {
            **p,
            **{name: round(p[name] / factor, 4) for name in ("open", "high", "low", "close")},
            "volume": round(p["volume"] * factor),
        }
        for p in prices
    ]
