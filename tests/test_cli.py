from __future__ import annotations

import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from fin_analysis.cli import main
from fin_analysis.core import finnhub
from fin_analysis.errors import FinAnalysisError
from tests.support import ServiceTestCase, fetched, news


PROJECT_ROOT = Path(__file__).resolve().parents[1]


class CliSmokeTests(unittest.TestCase):
    def _env(self, home: str) -> dict[str, str]:
        env = os.environ.copy()
        env["FIN_ANALYSIS_HOME"] = home
        return env

    def test_lightweight_analyze_returns_json(self) -> None:
        with tempfile.TemporaryDirectory() as home:
            completed = subprocess.run(
                [
                    sys.executable,
                    "-m",
                    "fin_analysis",
                    "analyze",
                    "Apple beats earnings",
                    "--method",
                    "lightweight",
                ],
                cwd=PROJECT_ROOT,
                env=self._env(home),
                check=False,
                capture_output=True,
                text=True,
            )

        self.assertEqual(completed.returncode, 0, completed.stderr)
        result = json.loads(completed.stdout)
        self.assertEqual(result["label"], "positive")
        self.assertEqual(result["method"], "lightweight")
        self.assertEqual(result["engine"], "lightweight")

    def test_collect_without_keys_fails_clearly(self) -> None:
        with tempfile.TemporaryDirectory() as home:
            env = {**self._env(home), "ALPHA_VANTAGE_API_KEY": "", "FINNHUB_API_KEY": ""}
            completed = subprocess.run(
                [sys.executable, "-m", "fin_analysis", "collect", "--symbols", "AAPL"],
                cwd=PROJECT_ROOT,
                env=env,
                check=False,
                capture_output=True,
                text=True,
            )

        self.assertEqual(completed.returncode, 1, completed.stderr)
        self.assertEqual(json.loads(completed.stdout)["code"], "NO_API_KEY")


class CollectCommandTests(ServiceTestCase):
    def run_cli(self, *argv: str) -> tuple[int, dict]:
        out = io.StringIO()
        with redirect_stdout(out):
            code = main(list(argv))
        return code, json.loads(out.getvalue())

    def test_partial_and_total_failure_exit_codes(self) -> None:
        self.alpha_vantage.side_effect = FinAnalysisError("limit", "RATE_LIMITED")
        self.finnhub.return_value = fetched(news())
        code, result = self.run_cli("collect", "--symbols", "aapl")
        self.assertEqual((code, result["collected"]), (0, {"AAPL": 1}))
        self.assertEqual(result["sources"]["AAPL"]["alpha_vantage"]["code"], "RATE_LIMITED")

        self.finnhub.side_effect = FinAnalysisError("bad key", "INVALID_API_KEY")
        code, result = self.run_cli("collect", "--symbols", "AAPL")
        self.assertEqual(code, 1)
        self.assertIn("error", result)

    def test_news_and_report(self) -> None:
        self.finnhub.return_value = fetched(news())
        code, result = self.run_cli("news", "aapl")
        self.assertEqual((code, result["total_news"]), (0, 1))
        code, result = self.run_cli("report", "aapl")
        self.assertEqual((code, result["total_news"]), (0, 1))
        code, result = self.run_cli("report", "MSFT", "--offline")
        self.assertEqual((code, result["code"]), (1, "NOT_COLLECTED"))

    def test_report_fetches_on_demand_unless_offline(self) -> None:
        self.finnhub.return_value = fetched(news())
        code, result = self.run_cli("report", "AAPL")
        self.assertEqual((code, result["total_news"], result["overall_sentiment"]), (0, 1, "positive"))
        self.assertEqual(result["sources"]["finnhub"]["status"], "ok")
        self.run_cli("report", "AAPL", "--days", "90", "--offline")
        self.finnhub.assert_called_once()

    def test_market_data_commands(self) -> None:
        with patch.object(finnhub, "_get", return_value={"c": 10.0, "t": 1798146000}):
            code, result = self.run_cli("quote", "aapl")
            self.assertEqual((code, result["price"]), (0, 10.0))
            for command in ("fundamentals", "earnings"):
                code, result = self.run_cli(command, "AAPL")
                self.assertEqual((code, result["code"]), (1, "PROVIDER_ERROR"))


if __name__ == "__main__":
    unittest.main()
