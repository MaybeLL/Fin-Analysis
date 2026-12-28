"""Timestamps are stored as UTC text so SQLite can compare them as strings."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import List, Optional

_DB_FORMAT = "%Y-%m-%d %H:%M:%S"


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def to_db(value: datetime) -> str:
    """Format for storage. Naive datetimes are taken to be UTC already."""
    aware = value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    return aware.astimezone(timezone.utc).strftime(_DB_FORMAT)


def from_db(value: str) -> datetime:
    return datetime.strptime(value[:19], _DB_FORMAT).replace(tzinfo=timezone.utc)


def db_to_iso(value: Optional[str]) -> Optional[str]:
    return value[:19].replace(" ", "T") + "Z" if value else None


def dates_within(dates: List[str], days: int) -> List[str]:
    """Keep the YYYY-MM-DD dates that fall inside a look-back window."""
    first = (utc_now() - timedelta(days=days)).date().isoformat()
    return [d for d in dates if d >= first]


def dates_between(first: date, last: date) -> List[str]:
    return [(first + timedelta(days=i)).isoformat() for i in range((last - first).days + 1)]
