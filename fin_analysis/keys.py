"""Centralized API-key management.

Resolution precedence (highest to lowest):
  1. process environment variables (also populated from a .env file)
  2. sqlite ``settings`` table (written by ``fin-analysis init``)
  3. config.json ``api_keys``
  4. placeholder / missing -> None

No third-party dependencies: the .env parser is intentionally tiny.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from .paths import home_dir

# Providers the tool knows about.
PROVIDERS: List[str] = ["alpha_vantage", "finnhub"]

# Mapping between a provider and its environment variable / sqlite setting key.
ENV_VARS: Dict[str, str] = {
    "alpha_vantage": "ALPHA_VANTAGE_API_KEY",
    "finnhub": "FINNHUB_API_KEY",
}
SETTING_KEYS: Dict[str, str] = {
    "alpha_vantage": "alpha_vantage_api_key",
    "finnhub": "finnhub_api_key",
}

# Human labels used in prompts / config --show.
LABELS: Dict[str, str] = {
    "alpha_vantage": "Alpha Vantage (news needs a paid plan)",
    "finnhub": "Finnhub",
}


def _is_placeholder(value: Optional[str]) -> bool:
    return not value or str(value).strip() == "" or str(value).startswith("YOUR_")


# --------------------------------------------------------------------------- #
# .env loading
# --------------------------------------------------------------------------- #

def _candidate_env_files() -> List[Path]:
    """Where we look for a .env file, in priority order."""
    files = [Path.cwd() / ".env", home_dir() / ".env"]
    # De-duplicate while preserving order (cwd may equal home in edge cases).
    seen, out = set(), []
    for f in files:
        key = str(f.resolve()) if f.parent.exists() else str(f)
        if key not in seen:
            seen.add(key)
            out.append(f)
    return out


def parse_env_file(path: Path) -> Dict[str, str]:
    """Minimal KEY=VALUE parser. Ignores blanks, comments, and 'export ' prefix."""
    result: Dict[str, str] = {}
    try:
        text = path.read_text(encoding="utf-8")
    except (FileNotFoundError, OSError):
        return result
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[len("export "):]
        key, _, value = line.partition("=")
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key:
            result[key] = value
    return result


def load_dotenv() -> None:
    """Load candidate .env files into os.environ without overriding real env vars."""
    for env_file in _candidate_env_files():
        for key, value in parse_env_file(env_file).items():
            os.environ.setdefault(key, value)


# --------------------------------------------------------------------------- #
# Resolution
# --------------------------------------------------------------------------- #

def resolve_key(provider: str, config: Optional[Dict[str, Any]] = None, db: Any = None) -> Tuple[Optional[str], str]:
    """Return (value, source) for a provider. source in {env, sqlite, config, none}.

    Assumes load_dotenv() has already run, so .env values live in os.environ and
    are reported here as source "env".
    """
    env_val = os.environ.get(ENV_VARS[provider])
    if not _is_placeholder(env_val):
        return env_val, "env"

    if db is not None:
        db_val = db.get_setting(SETTING_KEYS[provider])
        if not _is_placeholder(db_val):
            return db_val, "sqlite"

    if config is not None:
        cfg_val = (config.get("api_keys") or {}).get(provider)
        if not _is_placeholder(cfg_val):
            return cfg_val, "config"

    return None, "none"


def resolve_all(config: Optional[Dict[str, Any]] = None, db: Any = None) -> Dict[str, Tuple[Optional[str], str]]:
    return {p: resolve_key(p, config, db) for p in PROVIDERS}


# --------------------------------------------------------------------------- #
# Persistence
# --------------------------------------------------------------------------- #

def save_to_sqlite(db: Any, provider: str, value: str) -> None:
    db.set_setting(SETTING_KEYS[provider], value)


def save_to_env(provider: str, value: str, env_path: Path) -> None:
    """Upsert a provider's key into a .env file, preserving other lines."""
    var = ENV_VARS[provider]
    lines: List[str] = []
    if env_path.exists():
        lines = env_path.read_text(encoding="utf-8").splitlines()

    new_line = f"{var}={value}"
    replaced = False
    for i, raw in enumerate(lines):
        stripped = raw.strip()
        candidate = stripped[len("export "):] if stripped.startswith("export ") else stripped
        if candidate.split("=", 1)[0].strip() == var:
            lines[i] = new_line
            replaced = True
            break
    if not replaced:
        lines.append(new_line)

    env_path.parent.mkdir(parents=True, exist_ok=True)
    env_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def mask(value: Optional[str]) -> Optional[str]:
    if not value:
        return None
    s = str(value)
    return (s[:4] + "…" + s[-2:]) if len(s) > 6 else "***"
