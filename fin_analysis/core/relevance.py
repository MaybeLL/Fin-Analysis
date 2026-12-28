"""Decide whether an article actually mentions a company.

Providers tag loosely related stories with a ticker, so a story about Nike can show
up under AAPL. Matching is by name and ticker, and is case-aware so that "apple" the
fruit or a travel "visa" does not count.
"""

from __future__ import annotations

import re
from typing import Callable, Iterable, List, Optional

Matcher = Callable[[str, str], Optional[str]]

# Names the press uses that cannot be derived from the legal name.
KNOWN_ALIASES = {
    "AMZN": ("Amazon", "AWS"),
    "BRK.A": ("Berkshire", "Buffett"),
    "BRK.B": ("Berkshire", "Buffett"),
    "GOOG": ("Google",),
    "GOOGL": ("Google",),
    "JPM": ("JPMorgan", "JP Morgan"),
    "KO": ("Coke",),
    "META": ("Facebook", "Instagram", "WhatsApp"),
    "TSM": ("TSMC", "Taiwan Semi"),
}
_LEGAL_SUFFIX = re.compile(
    r"[\s,]+(?:inc|incorporated|corp|corporation|company|co|ltd|limited|llc|plc|sa|nv|ag|se|lp|"
    r"holdings?|group|class [a-c]|&)\.?$",
    re.IGNORECASE,
)
# Dropped only when a single distinctive word remains ("Ford Motor", "Meta Platforms").
_DESCRIPTOR = re.compile(r"^(\S+)\s+(?:motors?|platforms?|manufacturing|technologies|technology|\.?com)$", re.IGNORECASE)
_TOO_GENERIC = {"general", "american", "united", "national", "first", "international", "applied", "advanced"}
# Shorter tickers are also ordinary words or letters, so they need explicit notation.
_MIN_BARE_TICKER = 3


def company_terms(symbol: str, name: Optional[str], extra: Iterable[str] = ()) -> List[str]:
    """Names to look for, not including the ticker itself."""
    terms = [*KNOWN_ALIASES.get(symbol, ()), *extra]
    if name:
        short = re.sub(r"^the\s+", "", name.strip(), flags=re.IGNORECASE)
        while (stripped := _LEGAL_SUFFIX.sub("", short)) != short:
            short = stripped
        terms.append(short)
        descriptor = _DESCRIPTOR.match(short)
        if descriptor and descriptor.group(1).lower() not in _TOO_GENERIC:
            terms.append(descriptor.group(1))
    return list(dict.fromkeys(term for term in terms if term))


def _ticker_pattern(symbol: str) -> str:
    ticker = re.escape(symbol)
    notation = rf"\${ticker}(?!\w)|\((?:[A-Za-z]+:\s*)?{ticker}\)|\b(?:NYSE|NASDAQ|Nasdaq):\s*{ticker}(?!\w)"
    return notation if len(symbol) < _MIN_BARE_TICKER else rf"{notation}|(?<!\w){ticker}(?!\w)"


def build_matcher(symbol: str, name: Optional[str], extra: Iterable[str] = ()) -> Matcher:
    """Return a function giving where an article mentions the company: title, summary, or None."""
    spellings = {
        spelling for term in company_terms(symbol, name, extra) for spelling in (term, term.upper())
    }
    # Escaped hyphens also match a space: "Coca-Cola" is often written "Coca Cola".
    names = [rf"(?<!\w){re.escape(s)}(?!\w)".replace(r"\-", "[- ]") for s in sorted(spellings)]
    pattern = re.compile("|".join([_ticker_pattern(symbol), *names]))

    def mentioned_in(title: str, summary: str) -> Optional[str]:
        if pattern.search(title or ""):
            return "title"
        return "summary" if pattern.search(summary or "") else None

    return mentioned_in
