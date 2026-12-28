"""Earnings against expectations, and the next report date."""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from .caching import fetch_cached
from .context import Context
from .core import finnhub
from .core.times import utc_now
from .core.validation import check_range, normalize_symbol
from .errors import FinAnalysisError
from .profiles import find_profile
from .quotes import MAX_AGE_LIMIT, get_quote

DEFAULT_MAX_AGE_MINUTES = 24 * 60
TIMING = {"bmo": "before market open", "amc": "after market close", "dmh": "during market hours"}


def get_earnings(context: Context, symbol: str, max_age_minutes: int = DEFAULT_MAX_AGE_MINUTES) -> Dict[str, Any]:
    symbol = normalize_symbol(symbol)
    check_range("max_age_minutes", max_age_minutes, 0, MAX_AGE_LIMIT)
    data, source = fetch_cached(context, "earnings", symbol, max_age_minutes, finnhub.fetch_earnings)
    profile = find_profile(context, symbol)
    currency = profile and (profile.get("estimate_currency") or profile.get("currency"))
    return {
        "symbol": symbol,
        "currency": currency,
        "next_report": _next_report(data["calendar"]),
        "history": _history(data["surprises"], data["calendar"]),
        "warnings": _warnings(context, symbol, currency, data["surprises"]),
        "source": source,
    }


def _warnings(
    context: Context, symbol: str, currency: Optional[str], surprises: List[Dict[str, Any]]
) -> List[str]:
    if currency is None:
        return ["The currency of these figures could not be determined."]
    if currency != "USD":
        return [
            f"Figures are in {currency}, and EPS may be per ordinary share rather than per ADR; "
            "do not combine EPS with the USD price."
        ]
    # A quarter's EPS above the share price means it is for another class: BRK.B gets BRK.A figures.
    largest = max((abs(q["actual"]) for q in surprises if q.get("actual") is not None), default=0)
    try:
        price = get_quote(context, symbol)["price"]
    except FinAnalysisError:
        return []
    if largest > price:
        return ["EPS appears to be for a different share class; do not combine it with this symbol's price."]
    return []


def _next_report(calendar: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    today = utc_now().date().isoformat()
    upcoming = [e for e in calendar if e.get("epsActual") is None and (e.get("date") or "") >= today]
    if not upcoming:
        return None
    entry = min(upcoming, key=lambda e: e["date"])
    return {
        "date": entry["date"],
        "timing": TIMING.get(entry.get("hour") or ""),
        "fiscal_year": entry.get("year"),
        "fiscal_quarter": entry.get("quarter"),
        "eps_estimate": entry.get("epsEstimate"),
        "revenue_estimate": entry.get("revenueEstimate"),
    }


def _history(surprises: List[Dict[str, Any]], calendar: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Newest first. Revenue is only known for reports still in the calendar window."""
    reports = {(e.get("year"), e.get("quarter")): e for e in calendar}
    rows = []
    for quarter in sorted(surprises, key=lambda q: q.get("period") or "", reverse=True):
        actual, estimate = quarter.get("actual"), quarter.get("estimate")
        report = reports.get((quarter.get("year"), quarter.get("quarter")), {})
        rows.append({
            "fiscal_year": quarter.get("year"),
            "fiscal_quarter": quarter.get("quarter"),
            "period": quarter.get("period"),
            "eps_actual": actual,
            "eps_estimate": estimate,
            "surprise_percent": quarter.get("surprisePercent"),
            "beat": None if actual is None or estimate is None else actual > estimate,
            "reported_on": report.get("date"),
            "revenue_actual": report.get("revenueActual"),
            "revenue_estimate": report.get("revenueEstimate"),
        })
    return rows
