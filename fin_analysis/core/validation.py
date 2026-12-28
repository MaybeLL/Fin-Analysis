from __future__ import annotations

import re

from ..errors import FinAnalysisError

_SYMBOL = re.compile(r"[A-Z0-9][A-Z0-9.\-]{0,11}")


def normalize_symbol(symbol: str) -> str:
    """Return the canonical (upper-case) ticker, rejecting anything malformed."""
    normalized = str(symbol or "").strip().upper()
    if not _SYMBOL.fullmatch(normalized):
        raise FinAnalysisError(f"Invalid ticker symbol: {symbol!r}", "BAD_INPUT")
    return normalized


def check_range(name: str, value: int, low: int, high: int) -> None:
    if not low <= value <= high:
        raise FinAnalysisError(f"{name} must be between {low} and {high}, got {value}.", "BAD_INPUT")
