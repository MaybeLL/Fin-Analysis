"""Latest price of a stock or fund."""

from __future__ import annotations

import logging
from typing import Any, Dict, Optional

from .caching import fetch_cached
from .context import Context
from .core import finnhub
from .core.validation import check_range, normalize_symbol
from .errors import FinAnalysisError

logger = logging.getLogger(__name__)

DEFAULT_MAX_AGE_MINUTES = 1
MAX_AGE_LIMIT = 365 * 24 * 60


def get_quote(context: Context, symbol: str, max_age_minutes: int = DEFAULT_MAX_AGE_MINUTES) -> Dict[str, Any]:
    symbol = normalize_symbol(symbol)
    check_range("max_age_minutes", max_age_minutes, 0, MAX_AGE_LIMIT)
    quote, source = fetch_cached(context, "quote", symbol, max_age_minutes, finnhub.fetch_quote)
    return {"symbol": symbol, "currency": "USD", **quote, "market": _market_status(context), "source": source}


def _market_status(context: Context) -> Optional[Dict[str, Any]]:
    """Whether US markets are open, or None if unknown. Never fails the quote itself."""
    try:
        status, source = fetch_cached(
            context, "market_status", "US", DEFAULT_MAX_AGE_MINUTES, finnhub.fetch_market_status
        )
    except FinAnalysisError as e:
        logger.warning("Could not look up the market status: %s", e)
        return None
    return None if source["status"] == "stale" else status
