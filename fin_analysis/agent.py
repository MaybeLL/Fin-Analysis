#!/usr/bin/env python3
"""
Stdio JSON agent for Fin-Analysis.

Speaks a simple JSON-over-stdio protocol (one JSON object per line). Only writes
JSON to stdout; all logs and library prints go to stderr. Used by the VS Code
extension and available via ``fin-analysis serve`` for any host that wants a
long-lived connection instead of one-shot CLI calls.

Request format (one JSON per line):
  {"id": "<string>", "method": "runReport", "params": {"symbol": "AAPL", "days": 7}}

Response format:
  {"id": "<string>", "result": {...}}
  or {"id": "<string>", "error": {"message": "...", "code": "..."}}
"""

from __future__ import annotations

import json
import os
import sys
import traceback
from contextlib import contextmanager
from typing import Any, Dict, Optional

from . import __version__
from .paths import default_config_path


@contextmanager
def stdout_to_stderr():
    """Redirect prints from dependencies to stderr so stdout stays JSON-only."""
    orig_stdout = sys.stdout
    try:
        sys.stdout = sys.stderr
        yield
    finally:
        sys.stdout = orig_stdout


def write_json(obj: Dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


class AgentState:
    def __init__(self) -> None:
        env_config = os.environ.get("FIN_ANALYSIS_CONFIG")
        self.config_path: str = os.path.abspath(env_config) if env_config else default_config_path()
        self._sna: Optional[Any] = None  # StockNewsAnalyzer instance
        self._analysis_method: Optional[str] = None

    def _ensure_analyzer(self):
        if self._sna is None:
            from .service import StockNewsAnalyzer
            with stdout_to_stderr():
                self._sna = StockNewsAnalyzer(self.config_path)
            if self._analysis_method:
                with stdout_to_stderr():
                    self._sna.set_analysis_method(self._analysis_method)
        return self._sna

    def set_config(self, path: str) -> Dict[str, Any]:
        self.config_path = os.path.abspath(path)
        # Reset so the next call reloads with new config
        self._sna = None
        return {"ok": True, "config": self.config_path}

    def set_analysis_method(self, method: str) -> Dict[str, Any]:
        self._analysis_method = method
        sna = self._ensure_analyzer()
        with stdout_to_stderr():
            sna.set_analysis_method(method)
        return {"ok": True, "method": method}

    def run_once(self) -> Dict[str, Any]:
        sna = self._ensure_analyzer()
        with stdout_to_stderr():
            sna.run_once()
        return {"ok": True}

    def collect_symbols(self, symbols: list[str]) -> Dict[str, Any]:
        sna = self._ensure_analyzer()
        collected = {}
        with stdout_to_stderr():
            for sym in symbols:
                items = sna.collect_news_for_stock(sym)
                collected[sym] = len(items)
        return {"ok": True, "collected": collected}

    def run_report(self, symbol: str, days: int = 7) -> Dict[str, Any]:
        sna = self._ensure_analyzer()
        with stdout_to_stderr():
            report = sna.generate_analysis_report(symbol, days)
        return {"ok": True, "report": report}

    def get_recent_news(self, symbol: str, days: int = 7) -> Dict[str, Any]:
        # Use underlying DB helper to avoid recomputing
        with stdout_to_stderr():
            from .core.db import NewsDatabase
            db = NewsDatabase()
            rows = db.get_recent_news(symbol, days)
        return {"ok": True, "items": rows}


def handle_request(state: AgentState, req: Dict[str, Any]) -> Dict[str, Any]:
    _id = req.get("id")
    method = (req.get("method") or "").strip()
    params = req.get("params") or {}

    try:
        if method == "ping":
            return {"id": _id, "result": {"ok": True}}
        if method == "getVersion":
            return {"id": _id, "result": {"version": __version__}}
        if method == "setConfigPath":
            result = state.set_config(params.get("path") or default_config_path())
            return {"id": _id, "result": result}
        if method == "setAnalysisMethod":
            result = state.set_analysis_method(params.get("method", "auto"))
            return {"id": _id, "result": result}
        if method == "runOnce":
            result = state.run_once()
            return {"id": _id, "result": result}
        if method == "collectSymbols":
            syms = params.get("symbols") or []
            result = state.collect_symbols(list(map(str, syms)))
            return {"id": _id, "result": result}
        if method == "runReport":
            symbol = params.get("symbol")
            days = int(params.get("days", 7))
            result = state.run_report(symbol, days)
            return {"id": _id, "result": result}
        if method == "getRecentNews":
            symbol = params.get("symbol")
            days = int(params.get("days", 7))
            result = state.get_recent_news(symbol, days)
            return {"id": _id, "result": result}
        if method == "shutdown":
            return {"id": _id, "result": {"ok": True, "shutdown": True}}

        return {"id": _id, "error": {"message": f"Unknown method: {method}", "code": "METHOD_NOT_FOUND"}}
    except Exception as e:
        # Ensure errors never break the stream; include traceback in stderr
        traceback.print_exc()
        return {"id": _id, "error": {"message": str(e), "code": "INTERNAL_ERROR"}}


def main() -> int:
    state = AgentState()
    # Unbuffered
    os.environ.setdefault("PYTHONUNBUFFERED", "1")

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception as e:
            write_json({"id": None, "error": {"message": f"Invalid JSON: {e}", "code": "PARSE_ERROR"}})
            continue

        resp = handle_request(state, req)
        write_json(resp)

        # Optional shutdown
        if resp.get("result", {}).get("shutdown"):
            break

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
