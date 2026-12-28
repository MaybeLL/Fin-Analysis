#!/usr/bin/env python3
"""Command-line interface for fin-analysis.

Designed to be shelled out to by AI agents and scripts: every subcommand prints a
single JSON object to stdout and uses a non-zero exit code on failure. All
diagnostics, progress, and third-party library noise go to stderr so stdout stays
machine-parseable.

Examples:
  fin-analysis analyze "Apple beats earnings, stock surges"
  fin-analysis init                       # interactively set API keys (stored in sqlite)
  fin-analysis report AAPL --days 7
  fin-analysis collect --symbols AAPL TSLA
  fin-analysis install-skill              # teach Claude Code to use this CLI
  fin-analysis download-model
  fin-analysis quote AAPL
  fin-analysis fundamentals AAPL
  fin-analysis earnings AAPL
  fin-analysis history AAPL --interval weekly
  fin-analysis news AAPL --days 3
"""

from __future__ import annotations

import argparse
import json
import sys
from contextlib import redirect_stdout
from pathlib import Path
from typing import Any, Dict, List

from . import __version__, earnings, fundamentals, history, keys, quotes, skill
from .context import load_context
from .core.db import Database
from .core.validation import normalize_symbol
from .errors import FinAnalysisError
from .news import NewsService
from .paths import default_config_path, default_db_path, default_model_cache_dir

METHODS = ("auto", "finbert", "lightweight")


def stdout_to_stderr():
    """Redirect prints from dependencies to stderr so stdout stays JSON-only."""
    return redirect_stdout(sys.stderr)


def _emit(obj: Dict[str, Any]) -> None:
    """Write a single JSON object to stdout."""
    sys.stdout.write(json.dumps(obj, ensure_ascii=False, indent=2) + "\n")
    sys.stdout.flush()


def _fail(message: str, code: str = "ERROR") -> int:
    _emit({"error": message, "code": code})
    return 1


def _is_tty() -> bool:
    return bool(sys.stdin.isatty() and sys.stdout.isatty())


def _prompt_keys(db: Any, config: Any, providers: List[str]) -> Dict[str, str]:
    """Interactively prompt for each provider's key on a TTY.

    Prompts are written to stderr so stdout stays JSON-only. Returns only the
    providers the user actually entered a value for.
    """
    entries: Dict[str, str] = {}
    print("Enter API keys (press Enter to keep the current value):", file=sys.stderr)
    for provider in providers:
        current, source = keys.resolve_key(provider, config, db)
        hint = f"[current: {keys.mask(current)} via {source}]" if current else "[not set]"
        print(f"  {keys.LABELS[provider]} API key {hint}: ", end="", file=sys.stderr, flush=True)
        try:
            value = input().strip()
        except EOFError:
            value = ""
        if value:
            entries[provider] = value
    return entries


def _persist_keys(entries: Dict[str, str], db: Any, to_env: bool, env_path: Path) -> Dict[str, Any]:
    """Persist entered keys to sqlite (always) and optionally to a .env file."""
    written: Dict[str, Any] = {}
    for provider, value in entries.items():
        if not value:
            continue
        keys.save_to_sqlite(db, provider, value)
        targets = ["sqlite"]
        if to_env:
            keys.save_to_env(provider, value, env_path)
            targets.append(str(env_path))
        written[provider] = {"value": keys.mask(value), "targets": targets}
    return written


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
    with stdout_to_stderr():
        news = NewsService(load_context(args.config, args.db))
        if args.offline:
            report = news.stored_report(args.symbol, args.days)
        else:
            report = news.get_sentiment_report(args.symbol, args.days, args.max_age)

    _emit(report)
    return 0


def cmd_news(args: argparse.Namespace) -> int:
    with stdout_to_stderr():
        news = NewsService(load_context(args.config, args.db))
        result = news.get_news(args.symbol, args.days, args.limit, args.max_age, args.include_unrelated)

    _emit(result)
    return 0


def cmd_market_data(args: argparse.Namespace) -> int:
    _emit(args.query(load_context(args.config, args.db), args.symbol, args.max_age))
    return 0


def cmd_history(args: argparse.Namespace) -> int:
    context = load_context(args.config, args.db)
    _emit(history.get_price_history(context, args.symbol, args.interval, args.limit, args.max_age))
    return 0


def cmd_init(args: argparse.Namespace) -> int:
    keys.load_dotenv()
    db = Database(args.db)
    to_env = bool(args.env or args.env_file)
    env_path = Path(args.env_file) if args.env_file else (Path.cwd() / ".env")

    flag_entries: Dict[str, str] = {}
    if args.alpha_vantage:
        flag_entries["alpha_vantage"] = args.alpha_vantage
    if args.finnhub:
        flag_entries["finnhub"] = args.finnhub

    if flag_entries:
        entries = flag_entries
    elif _is_tty():
        entries = _prompt_keys(db, None, keys.PROVIDERS)
    else:
        return _fail(
            "No API keys provided and no TTY for interactive input. Pass "
            "--alpha-vantage/--finnhub, set ALPHA_VANTAGE_API_KEY/FINNHUB_API_KEY, "
            "or run `fin-analysis init` in a terminal.",
            "NO_INPUT",
        )

    if not entries:
        _emit({"ok": True, "written": {}, "note": "No keys entered; nothing changed."})
        return 0

    written = _persist_keys(entries, db, to_env, env_path)
    _emit({"ok": True, "written": written})
    return 0


def cmd_collect(args: argparse.Namespace) -> int:
    context = load_context(args.config, args.db)

    # First-run convenience: if keys are missing and we're on a TTY, offer to enter
    # them now. Never blocks a non-TTY (agent) invocation.
    missing = [p for p in context.news_providers if context.api_key(p) is None]
    if missing and _is_tty() and not args.no_input:
        entries = _prompt_keys(context.db, context.config, missing)
        _persist_keys(entries, context.db, False, Path.cwd() / ".env")

    with stdout_to_stderr():
        news = NewsService(context, args.method or "auto")
        symbols = [normalize_symbol(sym) for sym in args.symbols or context.config.get("stocks", [])]
        sources: Dict[str, Any] = {}
        failures: Dict[str, FinAnalysisError] = {}
        for sym in symbols:
            try:
                sources[sym] = news.collect(sym)
            except FinAnalysisError as e:
                failures[sym] = e

    collected = {sym: sum(s.get("fetched", 0) for s in status.values()) for sym, status in sources.items()}
    result: Dict[str, Any] = {
        "collected": collected,
        "total": sum(collected.values()),
        "sources": sources,
        "db": context.db.db_path,
    }
    if failures:
        first = next(iter(failures.values()))
        result = {
            **result,
            "failed": {sym: {"code": e.code, "message": str(e)} for sym, e in failures.items()},
            "error": f"Collection failed for {', '.join(failures)}: {first}",
            "code": first.code,
        }
    _emit(result)
    return 1 if failures else 0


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


def cmd_install_skill(args: argparse.Namespace) -> int:
    if args.dir:
        skills_dir = Path(args.dir)
    else:
        skills_dir = skill.project_skills_dir() if args.project else skill.user_skills_dir()
    _emit(skill.install_skill(skills_dir, args.force))
    return 0


def cmd_config(args: argparse.Namespace) -> int:
    context = load_context(args.config, args.db)
    if args.init:
        _emit({"ok": True, "config": context.config_path, "action": "initialized"})
        return 0

    # Default / --show: print the config with masked secrets + key sources.
    resolved = keys.resolve_all(context.config, context.db)

    cfg = json.loads(json.dumps(context.config))  # deep copy
    cfg["api_keys"] = {p: keys.mask(val) for p, (val, _s) in resolved.items()}
    key_sources = {p: {"source": src, "value": keys.mask(val)} for p, (val, src) in resolved.items()}

    _emit({
        "config_path": context.config_path,
        "db": context.db.db_path,
        "api_keys": key_sources,
        "config": cfg,
    })
    return 0


# --------------------------------------------------------------------------- #
# Parser
# --------------------------------------------------------------------------- #

def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="fin-analysis",
        description="US stock prices, fundamentals, earnings, and news (JSON output for agents).",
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
    p_report = sub.add_parser("report", help="Summarize news sentiment for a symbol, fetching news when stored news is stale.")
    p_report.add_argument("symbol", help="Ticker symbol, e.g. AAPL.")
    p_report.add_argument("--days", type=int, default=7, help="Look-back window; more than 30 needs --offline.")
    p_report.add_argument("--max-age", type=int, default=60, help="Reuse news fetched within this many minutes.")
    p_report.add_argument("--offline", action="store_true", help="Use stored news only, without fetching.")
    p_report.add_argument("--config", default=None, help=f"Config file path (default: {default_config_path()}).")
    p_report.add_argument("--db", default=None, help=f"SQLite DB path (default: {default_db_path()}).")
    p_report.set_defaults(func=cmd_report)

    # news
    p_news = sub.add_parser("news", help="Print recent news for a symbol, fetching it when stored news is stale.")
    p_news.add_argument("symbol", help="Ticker symbol, e.g. AAPL.")
    p_news.add_argument("--days", type=int, default=7)
    p_news.add_argument("--limit", type=int, default=20)
    p_news.add_argument("--max-age", type=int, default=60, help="Reuse news fetched within this many minutes.")
    p_news.add_argument("--include-unrelated", action="store_true", help="Keep articles that never mention the company.")
    p_news.add_argument("--config", default=None)
    p_news.add_argument("--db", default=None)
    p_news.set_defaults(func=cmd_news)

    # quote / fundamentals / earnings
    for name, query, max_age, help_text in (
        ("quote", quotes.get_quote, quotes.DEFAULT_MAX_AGE_MINUTES, "Print the latest price."),
        ("fundamentals", fundamentals.get_fundamentals, fundamentals.DEFAULT_MAX_AGE_MINUTES,
         "Print valuation, profitability, growth, and quarterly trends."),
        ("earnings", earnings.get_earnings, earnings.DEFAULT_MAX_AGE_MINUTES,
         "Print the next earnings date and recent results against estimates."),
    ):
        p_data = sub.add_parser(name, help=help_text)
        p_data.add_argument("symbol", help="Ticker symbol, e.g. AAPL.")
        p_data.add_argument("--max-age", type=int, default=max_age, help="Reuse data fetched within this many minutes.")
        p_data.add_argument("--config", default=None)
        p_data.add_argument("--db", default=None)
        p_data.set_defaults(func=cmd_market_data, query=query)

    # history
    p_history = sub.add_parser("history", help="Print past prices with returns, range, and drawdown.")
    p_history.add_argument("symbol", help="Ticker symbol, e.g. AAPL.")
    p_history.add_argument("--interval", choices=history.INTERVALS, default="daily",
                           help="daily: last 100 trading days; weekly: up to 10 years.")
    p_history.add_argument("--limit", type=int, default=None, help="Number of bars (default: 100 daily, 52 weekly).")
    p_history.add_argument("--max-age", type=int, default=history.DEFAULT_MAX_AGE_MINUTES,
                           help="Reuse data fetched within this many minutes.")
    p_history.add_argument("--config", default=None)
    p_history.add_argument("--db", default=None)
    p_history.set_defaults(func=cmd_history)

    # collect
    p_collect = sub.add_parser("collect", help="Fetch news and store it with sentiment.")
    p_collect.add_argument("--symbols", nargs="*", help="Symbols to collect (default: config 'stocks').")
    p_collect.add_argument("--method", choices=METHODS, default=None)
    p_collect.add_argument("--config", default=None)
    p_collect.add_argument("--db", default=None)
    p_collect.add_argument("--no-input", action="store_true", help="Never prompt for missing API keys, even on a TTY.")
    p_collect.set_defaults(func=cmd_collect)

    # init (API keys)
    p_init = sub.add_parser("init", help="Set API keys (interactive on a TTY; stored in sqlite).")
    p_init.add_argument("--alpha-vantage", default=None, help="Alpha Vantage API key (non-interactive).")
    p_init.add_argument("--finnhub", default=None, help="Finnhub API key (non-interactive).")
    p_init.add_argument("--env", action="store_true", help="Also write keys to a .env file (default ./.env).")
    p_init.add_argument("--env-file", default=None, help="Path to the .env file to write (implies --env).")
    p_init.add_argument("--db", default=None)
    p_init.set_defaults(func=cmd_init)

    # download-model
    p_dl = sub.add_parser("download-model", help="Pre-download the FinBERT model (requires [finbert] extra).")
    p_dl.add_argument("--cache-dir", default=default_model_cache_dir())
    p_dl.set_defaults(func=cmd_download_model)

    # install-skill
    p_skill = sub.add_parser("install-skill", help="Install or update the bundled Claude Code skill.")
    where = p_skill.add_mutually_exclusive_group()
    where.add_argument("--project", action="store_true", help="Install into ./.claude/skills instead of the user's.")
    where.add_argument("--dir", default=None, help="Install into this skills directory, e.g. for another agent.")
    p_skill.add_argument("--force", action="store_true", help="Replace a copy that was changed by hand.")
    p_skill.set_defaults(func=cmd_install_skill)

    # config
    p_config = sub.add_parser("config", help="Show or initialize configuration.")
    p_config.add_argument("--init", action="store_true", help="Create the default config file if missing.")
    p_config.add_argument("--show", action="store_true", help="Print the current config (secrets masked).")
    p_config.add_argument("--config", default=None)
    p_config.add_argument("--db", default=None)
    p_config.set_defaults(func=cmd_config)

    return parser


def main(argv=None) -> int:
    keys.load_dotenv()  # populate os.environ from .env before anything reads keys
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except KeyboardInterrupt:
        return 130
    except FinAnalysisError as e:
        return _fail(str(e), e.code)
    except Exception as e:  # noqa: BLE001 - top-level guard keeps stdout JSON-clean
        return _fail(str(e), "INTERNAL_ERROR")


if __name__ == "__main__":
    raise SystemExit(main())
