"""Cache-then-fetch with one policy for every kind of market data."""

from __future__ import annotations

from datetime import timedelta
from typing import Any, Callable, Dict, NamedTuple

from .context import Context
from .core.times import db_to_iso, from_db, utc_now
from .errors import FinAnalysisError


class Cached(NamedTuple):
    payload: Dict[str, Any]
    source: Dict[str, Any]


def fetch_cached(
    context: Context,
    kind: str,
    symbol: str,
    max_age_minutes: int,
    fetch: Callable[[str, str], Dict[str, Any]],
    provider: str = "finnhub",
) -> Cached:
    """Return stored data if fresh, otherwise fetch it from the provider and store it.

    When the fetch fails, older data is returned with status "stale" and the reason;
    the error is raised only when there is nothing to fall back to.
    """
    stored = context.db.get_cached(kind, symbol)
    if stored and utc_now() - from_db(stored["fetched_at"]) < timedelta(minutes=max_age_minutes):
        return Cached(stored["payload"], {"status": "cached", "fetched_at": db_to_iso(stored["fetched_at"])})
    try:
        payload = fetch(symbol, context.require_api_key(provider))
    except FinAnalysisError as e:
        if not stored:
            raise
        return Cached(stored["payload"], {
            "status": "stale",
            "fetched_at": db_to_iso(stored["fetched_at"]),
            "code": e.code,
            "message": str(e),
        })
    fetched_at = context.db.save_cached(kind, symbol, payload)
    return Cached(payload, {"status": "ok", "fetched_at": db_to_iso(fetched_at)})
