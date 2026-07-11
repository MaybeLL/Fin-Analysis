#!/usr/bin/env python3
"""Deprecated entry point kept for backwards compatibility.

The tool is now a proper CLI. Prefer:
  fin-analysis <command>            (after `pip install .` / `pipx install fin-analysis`)
  python -m fin_analysis <command>

This shim maps the old flags onto the new subcommands so existing scripts and
docs keep working.
"""

from __future__ import annotations

import sys


def main() -> int:
    import argparse

    from fin_analysis.cli import main as cli_main

    parser = argparse.ArgumentParser(description="股票新闻分析工具 (deprecated shim)")
    parser.add_argument("--config", default=None, help="配置文件路径")
    parser.add_argument("--db", default=None, help="SQLite 数据库路径")
    parser.add_argument("--once", action="store_true", help="运行一次后退出")
    parser.add_argument("--report", type=str, help="生成指定股票代码的分析报告")
    parser.add_argument("--days", type=int, default=7, help="报告分析的天数")
    args = parser.parse_args()

    print(
        "[deprecated] stock_news_analyzer.py is a compatibility shim; "
        "use `fin-analysis` or `python -m fin_analysis` instead.",
        file=sys.stderr,
    )

    common = []
    if args.config:
        common += ["--config", args.config]
    if args.db:
        common += ["--db", args.db]

    if args.report:
        return cli_main(["report", args.report, "--days", str(args.days), *common])
    if args.once:
        return cli_main(["collect", *common])

    # Old default (no args) started a blocking scheduler; keep that behavior.
    from fin_analysis.service import StockNewsAnalyzer

    StockNewsAnalyzer(config_file=args.config, db_path=args.db).start_scheduler()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
