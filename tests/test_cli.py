from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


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

    def test_stdio_agent_handles_ping(self) -> None:
        with tempfile.TemporaryDirectory() as home:
            completed = subprocess.run(
                [sys.executable, "-m", "fin_analysis", "serve"],
                cwd=PROJECT_ROOT,
                env=self._env(home),
                input='{"id":"1","method":"ping"}\n',
                check=False,
                capture_output=True,
                text=True,
            )

        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertEqual(json.loads(completed.stdout), {"id": "1", "result": {"ok": True}})


if __name__ == "__main__":
    unittest.main()
