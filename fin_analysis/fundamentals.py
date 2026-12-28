"""Valuation, profitability, growth, and quarterly trends.

Finnhub's figures look uniform but are not, so ambiguous ones are withheld (None)
and explained in ``warnings`` instead of being passed on:

* Foreign companies: amounts may be in the reporting currency, for the home listing.
* Some share classes (BRK.B) return the per-share figures of another class (BRK.A).
* Lenders: revenue excludes interest in some periods, which breaks every ratio built
  on it. They are recognizable by having no quarterly revenue series.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from .caching import fetch_cached
from .context import Context
from .core import finnhub
from .core.validation import check_range, normalize_symbol
from .errors import FinAnalysisError
from .profiles import find_profile
from .quotes import MAX_AGE_LIMIT, get_quote

DEFAULT_MAX_AGE_MINUTES = 24 * 60
TREND_QUARTERS = 8

# Output name -> Finnhub name. Percentages are already in percent.
SECTIONS: Dict[str, Dict[str, str]] = {
    "valuation": {
        "market_cap_millions": "marketCapitalization",
        "enterprise_value_millions": "enterpriseValue",
        "pe_ttm": "peTTM",
        "forward_pe": "forwardPE",
        "peg_ttm": "pegTTM",
        "ps_ttm": "psTTM",
        "pb": "pb",
        "price_to_fcf_ttm": "pfcfShareTTM",
        "ev_to_ebitda_ttm": "evEbitdaTTM",
        "dividend_yield_ttm_percent": "currentDividendYieldTTM",
    },
    "profitability": {
        "gross_margin_percent": "grossMarginTTM",
        "operating_margin_percent": "operatingMarginTTM",
        "net_margin_percent": "netProfitMarginTTM",
        "roe_percent": "roeTTM",
        "roa_percent": "roaTTM",
    },
    "growth": {
        "revenue_ttm_yoy_percent": "revenueGrowthTTMYoy",
        "revenue_quarter_yoy_percent": "revenueGrowthQuarterlyYoy",
        "revenue_5y_annualized_percent": "revenueGrowth5Y",
        "eps_ttm_yoy_percent": "epsGrowthTTMYoy",
        "eps_quarter_yoy_percent": "epsGrowthQuarterlyYoy",
        "eps_5y_annualized_percent": "epsGrowth5Y",
    },
    "financial_health": {
        "debt_to_equity": "totalDebt/totalEquityQuarterly",
        "current_ratio": "currentRatioQuarterly",
    },
    "price": {
        "beta": "beta",
        "week_52_high": "52WeekHigh",
        "week_52_high_date": "52WeekHighDate",
        "week_52_low": "52WeekLow",
        "week_52_low_date": "52WeekLowDate",
        "return_52_week_percent": "52WeekPriceReturnDaily",
        "return_year_to_date_percent": "yearToDatePriceReturnDaily",
    },
}
AMOUNTS = {"market_cap_millions", "enterprise_value_millions"}
LISTING_PRICES = set(SECTIONS["price"]) - {"beta"}
REVENUE_BASED = {
    "ps_ttm", "gross_margin_percent", "operating_margin_percent", "net_margin_percent",
    "revenue_ttm_yoy_percent", "revenue_quarter_yoy_percent", "revenue_5y_annualized_percent",
}
# Output name -> (Finnhub series, multiplier). Series margins are fractions.
TREND: Dict[str, tuple[str, float]] = {
    "eps": ("eps", 1),
    "revenue_per_share": ("salesPerShare", 1),
    "gross_margin_percent": ("grossMargin", 100),
    "operating_margin_percent": ("operatingMargin", 100),
    "net_margin_percent": ("netMargin", 100),
    "fcf_margin_percent": ("fcfMargin", 100),
}
PER_SHARE = {"eps", "revenue_per_share"}


def get_fundamentals(
    context: Context, symbol: str, max_age_minutes: int = DEFAULT_MAX_AGE_MINUTES
) -> Dict[str, Any]:
    symbol = normalize_symbol(symbol)
    check_range("max_age_minutes", max_age_minutes, 0, MAX_AGE_LIMIT)
    data, source = fetch_cached(context, "fundamentals", symbol, max_age_minutes, finnhub.fetch_fundamentals)
    metric, quarterly = data["metric"], data["quarterly"]
    profile = find_profile(context, symbol)
    withheld, warnings = _find_ambiguities(context, symbol, profile, metric, quarterly)
    return {
        "symbol": symbol,
        "name": profile and profile.get("name"),
        "industry": profile and profile.get("industry"),
        "currency": profile and profile.get("currency"),
        **{
            section: {name: None if name in withheld else _round(metric.get(key)) for name, key in fields.items()}
            for section, fields in SECTIONS.items()
        },
        "quarterly_trend": _trend(quarterly, withheld),
        "warnings": warnings,
        "source": source,
    }


def _find_ambiguities(
    context: Context,
    symbol: str,
    profile: Optional[Dict[str, Any]],
    metric: Dict[str, Any],
    quarterly: Dict[str, Any],
) -> tuple[set[str], List[str]]:
    """Return the output names to withhold and the reasons."""
    withheld: set[str] = set()
    warnings: List[str] = []
    currency = profile.get("currency") if profile else None

    if profile is None:
        withheld |= AMOUNTS | LISTING_PRICES
        warnings.append("Reporting currency could not be determined, so amounts and price ranges are withheld.")
    elif currency not in (None, "USD"):
        withheld |= AMOUNTS | LISTING_PRICES
        warnings.append(
            f"Reports in {currency}. Per-share figures are in {currency} per ordinary share, which can differ from "
            "one US-traded ADR; do not combine them with the USD price. Amounts and price ranges are withheld "
            "because their currency is ambiguous. Ratios are usable."
        )
    else:
        matches = _price_matches_range(context, symbol, metric)
        if matches is None:
            withheld |= LISTING_PRICES
            warnings.append("Price range withheld: it could not be checked against the current price.")
        elif not matches:
            withheld |= LISTING_PRICES | PER_SHARE
            warnings.append(
                "The provider's per-share data belongs to a different share class, so per-share figures and "
                "price ranges are withheld. Ratios are usable."
            )

    if currency and not quarterly.get("salesPerShare"):
        withheld |= REVENUE_BASED
        warnings.append(
            "Revenue-based metrics are withheld: the provider has no reliable revenue series for this company, "
            "which is typical for banks and other lenders."
        )
    return withheld, warnings


def _price_matches_range(context: Context, symbol: str, metric: Dict[str, Any]) -> Optional[bool]:
    """Whether the current price is plausible for the 52-week range; None if unknown."""
    low, high = metric.get("52WeekLow"), metric.get("52WeekHigh")
    if not low or not high:
        return None
    try:
        price = get_quote(context, symbol, DEFAULT_MAX_AGE_MINUTES)["price"]
    except FinAnalysisError:
        return None
    return low * 0.7 <= price <= high * 1.4  # the range can lag the price by a day or more


def _trend(quarterly: Dict[str, Any], withheld: set[str]) -> List[Dict[str, Any]]:
    """Join the series by date, newest first. They can have gaps or end early."""
    values = {
        name: {point["period"]: point["v"] for point in quarterly.get(series) or []}
        for name, (series, _factor) in TREND.items()
    }
    periods = sorted({period for series in values.values() for period in series}, reverse=True)[:TREND_QUARTERS]
    return [
        {
            "period_end": period,
            **{
                name: None if name in withheld and name in PER_SHARE else _round(values[name].get(period), factor)
                for name, (_series, factor) in TREND.items()
            },
        }
        for period in periods
    ]


def _round(value: Any, factor: float = 1) -> Any:
    return round(value * factor, 4) if isinstance(value, (int, float)) else value
