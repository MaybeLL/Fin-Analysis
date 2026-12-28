"""Company profiles: name, currency, and industry. These hardly ever change."""

from __future__ import annotations

import logging
from typing import Any, Dict, Optional

from .caching import fetch_cached
from .context import Context
from .core import finnhub
from .errors import FinAnalysisError

logger = logging.getLogger(__name__)

MAX_AGE_MINUTES = 30 * 24 * 60


def find_profile(context: Context, symbol: str) -> Optional[Dict[str, Any]]:
    """Return the profile, or None if it cannot be looked up.

    Funds and unknown symbols do have a profile, but its fields are empty.
    """
    try:
        return fetch_cached(context, "profile", symbol, MAX_AGE_MINUTES, finnhub.fetch_profile).payload
    except FinAnalysisError as e:
        logger.warning("Could not look up the company profile of %s: %s", symbol, e)
        return None
