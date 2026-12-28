"""Past prices with returns, range, and drawdown.

Daily bars cover about 100 trading days and are adjusted for splits. Weekly bars go
back years and are adjusted for splits and dividends.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional

from .caching import fetch_cached
from .context import Context
from .core import alpha_vantage
from .core.validation import check_range, normalize_symbol
from .errors import FinAnalysisError
from .quotes import MAX_AGE_LIMIT

DEFAULT_MAX_AGE_MINUTES = 12 * 60  # the free tier allows only 25 requests per day
FETCHERS = {"daily": alpha_vantage.fetch_daily, "weekly": alpha_vantage.fetch_weekly}
INTERVALS = tuple(FETCHERS)
DEFAULT_LIMIT = {"daily": 100, "weekly": 52}
MAX_LIMIT = {"daily": alpha_vantage.DAILY_BARS, "weekly": alpha_vantage.WEEKLY_BARS}
RETURN_WINDOWS = {
    "daily": {"5_days": 5, "21_days": 21, "63_days": 63},
    "weekly": {"4_weeks": 4, "13_weeks": 13, "26_weeks": 26, "1_year": 52, "3_years": 156, "5_years": 260},
}
PERIODS_PER_YEAR = {"daily": 252, "weekly": 52}
ADJUSTED_FOR = {"daily": ["splits"], "weekly": ["splits", "dividends"]}


def get_price_history(
    context: Context,
    symbol: str,
    interval: str = "daily",
    limit: Optional[int] = None,
    max_age_minutes: int = DEFAULT_MAX_AGE_MINUTES,
) -> Dict[str, Any]:
    symbol = normalize_symbol(symbol)
    if interval not in FETCHERS:
        raise FinAnalysisError(f"interval must be one of {', '.join(INTERVALS)}, got {interval!r}.", "BAD_INPUT")
    limit = DEFAULT_LIMIT[interval] if limit is None else limit
    check_range("limit", limit, 1, MAX_LIMIT[interval])
    check_range("max_age_minutes", max_age_minutes, 0, MAX_AGE_LIMIT)

    data, source = fetch_cached(
        context, f"history_{interval}", symbol, max_age_minutes, FETCHERS[interval], provider="alpha_vantage"
    )
    prices = data["prices"]
    shown = prices[-limit:]
    return {
        "symbol": symbol,
        "currency": "USD",
        "interval": interval,
        "adjusted_for": ADJUSTED_FOR[interval],
        "returns_percent": {name: _return(prices, bars) for name, bars in RETURN_WINDOWS[interval].items()},
        "summary": _summarize(shown, PERIODS_PER_YEAR[interval]),
        "prices": shown,
        "warnings": data["warnings"],
        "source": source,
    }


def _return(prices: List[Dict[str, Any]], bars: int) -> Optional[float]:
    if len(prices) <= bars:
        return None
    return _change(prices[-1 - bars]["close"], prices[-1]["close"])


def _change(before: float, after: float) -> float:
    return round((after / before - 1) * 100, 2)


def _summarize(prices: List[Dict[str, Any]], periods_per_year: int) -> Dict[str, Any]:
    """Describe exactly the prices that are returned. Changes are close to close."""
    highest = max(prices, key=lambda p: p["high"])
    lowest = min(prices, key=lambda p: p["low"])
    return {
        "start_date": prices[0]["date"],
        "end_date": prices[-1]["date"],
        "change_percent": _change(prices[0]["close"], prices[-1]["close"]),
        "high": highest["high"],
        "high_date": highest["date"],
        "low": lowest["low"],
        "low_date": lowest["date"],
        "max_drawdown_percent": _max_drawdown(prices),
        "annualized_volatility_percent": _volatility(prices, periods_per_year),
        "average_volume": round(sum(p["volume"] for p in prices) / len(prices)),
    }


def _max_drawdown(prices: List[Dict[str, Any]]) -> float:
    peak, worst = prices[0]["close"], 0.0
    for price in prices:
        peak = max(peak, price["close"])
        worst = min(worst, price["close"] / peak - 1)
    return round(worst * 100, 2)


def _volatility(prices: List[Dict[str, Any]], periods_per_year: int) -> Optional[float]:
    returns = [math.log(b["close"] / a["close"]) for a, b in zip(prices, prices[1:])]
    if len(returns) < 10:  # too few points to mean anything
        return None
    mean = sum(returns) / len(returns)
    variance = sum((r - mean) ** 2 for r in returns) / (len(returns) - 1)
    return round(math.sqrt(variance * periods_per_year) * 100, 2)
