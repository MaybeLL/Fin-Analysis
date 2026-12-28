from __future__ import annotations

import html
from typing import Optional


def clean_text(value: Optional[str]) -> str:
    return html.unescape(value or "").strip()
