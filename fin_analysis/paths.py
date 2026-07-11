"""Filesystem locations for fin-analysis.

Keeps the DB and default config out of the caller's current working directory so
the CLI behaves consistently no matter where an agent invokes it from.

Override the base directory with the ``FIN_ANALYSIS_HOME`` environment variable.
"""

from __future__ import annotations

import os
from pathlib import Path

ENV_HOME = "FIN_ANALYSIS_HOME"


def home_dir() -> Path:
    """Base directory for all fin-analysis data (created on demand)."""
    base = os.environ.get(ENV_HOME)
    path = Path(base).expanduser() if base else Path.home() / ".fin-analysis"
    path.mkdir(parents=True, exist_ok=True)
    return path


def default_db_path() -> str:
    return str(home_dir() / "stock_news.db")


def default_config_path() -> str:
    return str(home_dir() / "config.json")


def default_model_cache_dir() -> str:
    path = home_dir() / "models"
    return str(path)
