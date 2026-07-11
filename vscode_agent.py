#!/usr/bin/env python3
"""Backwards-compatible shim for the VS Code extension.

The stdio agent implementation now lives in ``fin_analysis.agent``. This file is
kept so the existing extension (which spawns ``python vscode_agent.py``) keeps
working. New callers should prefer ``fin-analysis serve`` or
``python -m fin_analysis serve``.
"""

from __future__ import annotations

from fin_analysis.agent import main

if __name__ == "__main__":
    raise SystemExit(main())
