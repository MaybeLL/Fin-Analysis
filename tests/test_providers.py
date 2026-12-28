from __future__ import annotations

import unittest
from datetime import datetime, timezone
from unittest.mock import Mock, patch

import requests

from fin_analysis.core import providers
from fin_analysis.errors import FinAnalysisError

KEY = "SECRETKEY123"


def response(payload, status: int = 200) -> Mock:
    return Mock(status_code=status, json=Mock(return_value=payload))


class ProviderTests(unittest.TestCase):
    def fetch(self, fetcher, **get):
        with patch.object(providers.requests, "get", **get):
            return fetcher("AAPL", KEY, 7)

    def assert_code(self, code: str, fetcher, **get) -> None:
        with self.assertRaises(FinAnalysisError) as ctx:
            self.fetch(fetcher, **get)
        self.assertEqual(ctx.exception.code, code)
        self.assertNotIn(KEY, str(ctx.exception))

    def test_alpha_vantage_failures(self) -> None:
        limit = f"We have detected your API key as {KEY} and our standard API rate limit is 25 requests per day."
        cases = [
            ("RATE_LIMITED", response({"Information": limit})),
            ("PLAN_REQUIRED", response({"Information": "Thank you! This is a premium endpoint."})),
            ("INVALID_API_KEY", response({"Error Message": "the parameter apikey is invalid or missing."})),
            ("PROVIDER_ERROR", response({"Information": f"Invalid inputs {KEY}"})),
            ("PROVIDER_ERROR", response({})),
            ("PROVIDER_ERROR", response({}, 500)),
        ]
        for code, resp in cases:
            with self.subTest(code=code):
                self.assert_code(code, providers.fetch_alpha_vantage, return_value=resp)

    def test_finnhub_failures(self) -> None:
        cases = [
            ("INVALID_API_KEY", response({"error": "Invalid API key"}, 401)),
            ("RATE_LIMITED", response({"error": "limit"}, 429)),
            ("PROVIDER_ERROR", response({"error": "nope"})),
        ]
        for code, resp in cases:
            with self.subTest(code=code):
                self.assert_code(code, providers.fetch_finnhub, return_value=resp)

    def test_network_error_does_not_leak_key(self) -> None:
        error = requests.ConnectionError(f"failed: https://host/?apikey={KEY}")
        self.assert_code("NETWORK_ERROR", providers.fetch_alpha_vantage, side_effect=error)

    def test_invalid_json(self) -> None:
        bad = Mock(status_code=200, json=Mock(side_effect=ValueError("bad")))
        self.assert_code("PROVIDER_ERROR", providers.fetch_finnhub, return_value=bad)

    def test_empty_results_are_not_errors(self) -> None:
        self.assertEqual(self.fetch(providers.fetch_finnhub, return_value=response([])).items, [])
        self.assertEqual(self.fetch(providers.fetch_alpha_vantage, return_value=response({"feed": []})).items, [])
        none = response({"Information": "No articles found. Please adjust the time range."})
        self.assertEqual(self.fetch(providers.fetch_alpha_vantage, return_value=none).items, [])

    def test_html_entities_are_decoded(self) -> None:
        resp = response([{"headline": "AT&amp;T&#39;s plan", "summary": None, "datetime": 1}])
        item = self.fetch(providers.fetch_finnhub, return_value=resp).items[0]
        self.assertEqual((item.title, item.content), ("AT&T's plan", ""))

    def test_full_alpha_vantage_response_reports_gaps(self) -> None:
        now = datetime.now(timezone.utc)
        feed = [{"title": "a", "time_published": now.strftime("%Y%m%dT%H%M%S")}] * providers.ALPHA_VANTAGE_LIMIT
        result = self.fetch(providers.fetch_alpha_vantage, return_value=response({"feed": feed}))
        self.assertEqual(len(result.incomplete_dates), 8)

    def test_parses_times_as_utc_and_drops_undated_items(self) -> None:
        expected = datetime(2026, 1, 2, 3, 4, 5, tzinfo=timezone.utc)
        av = response({"feed": [{"title": "a", "time_published": "20260102T030405"}, {"title": "undated"}]})
        fh = response([{"headline": "a", "datetime": int(expected.timestamp())}, {"headline": "undated", "datetime": 0}])
        for fetcher, resp in ((providers.fetch_alpha_vantage, av), (providers.fetch_finnhub, fh)):
            items = self.fetch(fetcher, return_value=resp).items
            self.assertEqual([(i.title, i.publish_time) for i in items], [("a", expected)])


if __name__ == "__main__":
    unittest.main()
