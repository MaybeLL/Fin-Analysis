#!/usr/bin/env python3
"""
股票新闻分析工具（CLI 入口）
使用 fin_analysis 包执行新闻抓取与情感分析。
"""

from __future__ import annotations

import json


def main() -> None:
    import argparse
    from fin_analysis.service import StockNewsAnalyzer

    parser = argparse.ArgumentParser(description="股票新闻分析工具")
    parser.add_argument("--config", default="config.json", help="配置文件路径")
    parser.add_argument("--once", action="store_true", help="运行一次后退出")
    parser.add_argument("--report", type=str, help="生成指定股票代码的分析报告")
    parser.add_argument("--days", type=int, default=7, help="报告分析的天数")

    args = parser.parse_args()
    analyzer = StockNewsAnalyzer(args.config)

    if args.report:
        report = analyzer.generate_analysis_report(args.report, args.days)
        print(json.dumps(report, indent=2, ensure_ascii=False))
    elif args.once:
        analyzer.run_once()
    else:
        analyzer.start_scheduler()


if __name__ == "__main__":
    main()

