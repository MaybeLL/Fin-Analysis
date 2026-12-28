"""Everything a query needs: configuration, storage, and API keys."""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any, Dict, Optional

from . import keys
from .core.db import Database
from .errors import FinAnalysisError
from .paths import default_config_path

DEFAULT_CONFIG: Dict[str, Any] = {
    "stocks": ["AAPL", "GOOGL", "MSFT", "TSLA"],
    "api_keys": {
        "alpha_vantage": "YOUR_ALPHA_VANTAGE_API_KEY",
        "finnhub": "YOUR_FINNHUB_API_KEY",
    },
    "analysis": {"use_finbert": True},
    "aliases": {},
}


@dataclass(frozen=True)
class Context:
    config: Dict[str, Any]
    config_path: str
    db: Database

    def api_key(self, provider: str) -> Optional[str]:
        """Resolved on every call, so a running server picks up newly stored keys."""
        return keys.resolve_key(provider, self.config, self.db)[0]

    def require_api_key(self, provider: str) -> str:
        key = self.api_key(provider)
        if not key:
            raise FinAnalysisError(
                f"No {keys.LABELS[provider]} API key is configured. Run `fin-analysis init`, or set "
                f"{keys.ENV_VARS[provider]}.",
                "NO_API_KEY",
            )
        return key


def load_context(config_path: Optional[str] = None, db_path: Optional[str] = None) -> Context:
    keys.load_dotenv()  # idempotent; honors .env even when not entered via the CLI
    path = config_path or default_config_path()
    return Context(config=_load_config(path), config_path=path, db=Database(db_path))


def _load_config(path: str) -> Dict[str, Any]:
    """Read the config file, creating it with defaults on first use."""
    try:
        with open(path, "r", encoding="utf-8") as f:
            config = json.load(f)
    except FileNotFoundError:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(DEFAULT_CONFIG, f, indent=2, ensure_ascii=False)
        return DEFAULT_CONFIG
    except ValueError as e:
        raise FinAnalysisError(f"Config file {path} is not valid JSON: {e}", "BAD_CONFIG") from e
    if not isinstance(config, dict):
        raise FinAnalysisError(f"Config file {path} must contain a JSON object.", "BAD_CONFIG")
    return config
