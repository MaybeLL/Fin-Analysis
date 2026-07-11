#!/usr/bin/env python3
"""Command-line interface for fin-analysis.

Designed to be shelled out to by AI agents and scripts: every subcommand prints a
single JSON object to stdout and uses a non-zero exit code on failure. All
diagnostics, progress, and third-party library noise go to stderr so stdout stays
machine-parseable.

Examples:
  fin-analysis analyze "Apple beats earnings, stock surges"
  fin-analysis report AAPL --days 7
  fin-analysis collect --symbols AAPL TSLA
  fin-analysis download-model
  echo '{"id":"1","method":"ping"}' | fin-analysis serve
"""

from __future__ import annotations

import argparse
import json
import sys
from typing import Any, Dict

from . import __version__
from .agent import stdout_to_stderr
from .paths import default_config_path, default_db_path, default_model_cache_dir

METHODS = ("auto", "finbert", "lightweight")


def _emit(obj: Dict[str, Any]) -> None:
    """Write a single JSON object to stdout."""
    sys.stdout.write(json.dumps(obj, ensure_ascii=False, indent=2) + "\n")
    sys.stdout.flush()


def _fail(message: str, code: str = "ERROR") -> int:
    _emit({"error": message, "code": code})
    return 1


# --------------------------------------------------------------------------- #
# Subcommand handlers
# --------------------------------------------------------------------------- #

def cmd_analyze(args: argparse.Namespace) -> int:
    from .core.analyzer import NewsAnalyzer

    text = args.text
    if not text or not text.strip():
        return _fail("No text provided to analyze.", "BAD_INPUT")

    # Skip loading torch entirely for the lightweight path.
    use_finbert = args.method != "lightweight"
    with stdout_to_stderr():
        analyzer = NewsAnalyzer(use_finbert=use_finbert, cache_dir=args.cache_dir)
        analyzer.set_analysis_method(args.method)
        score, label = analyzer.analyze_sentiment(text)

    engine = "finbert" if analyzer.finbert_model is not None and args.method != "lightweight" else "lightweight"
    _emit({
        "text": text,
        "score": round(float(score), 4),
        "label": label,
        "method": args.method,
        "engine": engine,
    })
    return 0


def cmd_report(args: argparse.Namespace) -> int:
    from .service import StockNewsAnalyzer

    with stdout_to_stderr():
        analyzer = StockNewsAnalyzer(config_file=args.config, db_path=args.db)
        report = analyzer.generate_analysis_report(args.symbol, args.days)

    _emit(report)
    return 1 if isinstance(report, dict) and "error" in report else 0


def cmd_collect(args: argparse.Namespace) -> int:
    from .service import StockNewsAnalyzer

    with stdout_to_stderr():
        analyzer = StockNewsAnalyzer(config_file=args.config, db_path=args.db)
        if args.method:
            analyzer.set_analysis_method(args.method)
        symbols = args.symbols or analyzer.config.get("stocks", [])
        collected: Dict[str, int] = {}
        for sym in symbols:
            items = analyzer.collect_news_for_stock(sym)
            collected[sym] = len(items)

    total = sum(collected.values())
    _emit({"collected": collected, "total": total, "db": analyzer.db_path or default_db_path()})
    return 0


def cmd_download_model(args: argparse.Namespace) -> int:
    try:
        import torch  # noqa: F401
        import transformers  # noqa: F401
    except Exception:
        return _fail(
            "FinBERT dependencies are not installed. Install the optional extra: "
            "pip install 'fin-analysis[finbert]' (or 'uv tool install fin-analysis[finbert]').",
            "MISSING_FINBERT_DEPS",
        )

    from .core.analyzer import NewsAnalyzer

    with stdout_to_stderr():
        analyzer = NewsAnalyzer(use_finbert=True, cache_dir=args.cache_dir)

    if analyzer.finbert_model is None:
        return _fail(
            f"Failed to download/load FinBERT into {args.cache_dir}. Check network access "
            "(model 'ProsusAI/finbert' is fetched from Hugging Face Hub).",
            "MODEL_LOAD_FAILED",
        )

    _emit({"ok": True, "model": "ProsusAI/finbert", "cache_dir": args.cache_dir})
    return 0


def cmd_serve(args: argparse.Namespace) -> int:
    from .agent import main as agent_main

    return agent_main()


def cmd_config(args: argparse.Namespace) -> int:
    from .service import StockNewsAnalyzer

    if args.init:
        with stdout_to_stderr():
            analyzer = StockNewsAnalyzer(config_file=args.config, db_path=args.db)
        _emit({"ok": True, "config": analyzer.config_file, "action": "initialized"})
        return 0

    # Default / --show: load config and print it with masked secrets.
    with stdout_to_stderr():
        analyzer = StockNewsAnalyzer(config_file=args.config, db_path=args.db)
    cfg = json.loads(json.dumps(analyzer.config))  # deep copy
    for key, val in (cfg.get("api_keys") or {}).items():
        if val and not str(val).startswith("YOUR_"):
            cfg["api_keys"][key] = str(val)[:4] + "…" + str(val)[-2:] if len(str(val)) > 6 else "***"
    _emit({"config_path": analyzer.config_file, "config": cfg})
    return 0


# --------------------------------------------------------------------------- #
# Parser
# --------------------------------------------------------------------------- #

def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="fin-analysis",
        description="Financial news sentiment analysis CLI (JSON output for agents).",
    )
    parser.add_argument("--version", action="version", version=f"fin-analysis {__version__}")

    sub = parser.add_subparsers(dest="command", required=True)

    # analyze
    p_analyze = sub.add_parser("analyze", help="Analyze sentiment of arbitrary text.")
    p_analyze.add_argument("text", help="Text to analyze.")
    p_analyze.add_argument("--method", choices=METHODS, default="auto")
    p_analyze.add_argument("--cache-dir", default=default_model_cache_dir(), help="FinBERT model cache directory.")
    p_analyze.set_defaults(func=cmd_analyze)

    # report
    p_report = sub.add_parser("report", help="Generate a sentiment report for a symbol from stored news.")
    p_report.add_argument("symbol", help="Ticker symbol, e.g. AAPL.")
    p_report.add_argument("--days", type=int, default=7)
    p_report.add_argument("--config", default=None, help=f"Config file path (default: {default_config_path()}).")
    p_report.add_argument("--db", default=None, help=f"SQLite DB path (default: {default_db_path()}).")
    p_report.set_defaults(func=cmd_report)

    # collect
    p_collect = sub.add_parser("collect", help="Fetch news and store it with sentiment.")
    p_collect.add_argument("--symbols", nargs="*", help="Symbols to collect (default: config 'stocks').")
    p_collect.add_argument("--method", choices=METHODS, default=None)
    p_collect.add_argument("--config", default=None)
    p_collect.add_argument("--db", default=None)
    p_collect.set_defaults(func=cmd_collect)

    # download-model
    p_dl = sub.add_parser("download-model", help="Pre-download the FinBERT model (requires [finbert] extra).")
    p_dl.add_argument("--cache-dir", default=default_model_cache_dir())
    p_dl.set_defaults(func=cmd_download_model)

    # serve
    p_serve = sub.add_parser("serve", help="Run the JSON-over-stdio agent server.")
    p_serve.set_defaults(func=cmd_serve)

    # config
    p_config = sub.add_parser("config", help="Show or initialize configuration.")
    p_config.add_argument("--init", action="store_true", help="Create the default config file if missing.")
    p_config.add_argument("--show", action="store_true", help="Print the current config (secrets masked).")
    p_config.add_argument("--config", default=None)
    p_config.add_argument("--db", default=None)
    p_config.set_defaults(func=cmd_config)

    return parser


def main(argv=None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except KeyboardInterrupt:
        return 130
    except Exception as e:  # noqa: BLE001 - top-level guard keeps stdout JSON-clean
        return _fail(str(e), "INTERNAL_ERROR")


if __name__ == "__main__":
    raise SystemExit(main())
