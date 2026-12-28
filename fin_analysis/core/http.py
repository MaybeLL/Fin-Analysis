"""HTTP access shared by the provider clients.

Error messages never contain the API key: requests puts full URLs in its exceptions.
"""

from __future__ import annotations

from typing import Any, Dict, Optional

import requests

from ..errors import FinAnalysisError

TIMEOUT_SECONDS = 30


def get_json(provider: str, url: str, params: Dict[str, Any], headers: Optional[Dict[str, str]] = None) -> Any:
    try:
        resp = requests.get(url, params=params, headers=headers, timeout=TIMEOUT_SECONDS)
    except requests.RequestException as e:
        # "from None": the original message can contain the full URL, key included.
        raise FinAnalysisError(f"{provider} request failed ({type(e).__name__}).", "NETWORK_ERROR") from None
    if resp.status_code == 401:
        raise FinAnalysisError(f"{provider} rejected the API key.", "INVALID_API_KEY")
    if resp.status_code == 403:
        raise FinAnalysisError(
            f"{provider}: this data is not included in the current plan (non-US listings are not).", "PLAN_REQUIRED"
        )
    if resp.status_code == 429:
        raise FinAnalysisError(f"{provider} rate limit reached.", "RATE_LIMITED")
    if resp.status_code != 200:
        raise FinAnalysisError(f"{provider} returned HTTP {resp.status_code}.", "PROVIDER_ERROR")
    try:
        return resp.json()
    except ValueError:
        raise FinAnalysisError(f"{provider} returned invalid JSON.", "PROVIDER_ERROR") from None
