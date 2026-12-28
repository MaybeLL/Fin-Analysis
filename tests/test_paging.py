from __future__ import annotations

import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import Mock, patch

from fin_analysis.core import providers
from fin_analysis.errors import FinAnalysisError

NOW = datetime(2026, 1, 10, 12, tzinfo=timezone.utc)


class FakeFinnhub:
    """Returns the newest CAP articles in the requested dates, like the real API."""

    CAP = 250

    def __init__(self, per_day: dict[int, int], fail_after: int | None = None):
        self.times = [
            datetime(2026, 1, day, tzinfo=timezone.utc) + timedelta(seconds=i)
            for day, count in per_day.items() for i in range(count)
        ]
        self.fail_after = fail_after
        self.calls = 0

    def get(self, _url, params, **_kwargs) -> Mock:
        self.calls += 1
        if self.fail_after is not None and self.calls > self.fail_after:
            return Mock(status_code=429)
        found = sorted((t for t in self.times if params["from"] <= t.strftime("%Y-%m-%d") <= params["to"]), reverse=True)
        return Mock(status_code=200, json=Mock(return_value=[
            {"headline": str(t), "url": str(t), "datetime": int(t.timestamp())} for t in found[:self.CAP]
        ]))


class FinnhubPagingTests(unittest.TestCase):
    def fetch(self, fake: FakeFinnhub):
        with patch.object(providers.requests, "get", fake.get), patch.object(providers, "utc_now", return_value=NOW):
            return providers.fetch_finnhub("NVDA", "k", 5)

    def test_quiet_stock_needs_one_request(self) -> None:
        fake = FakeFinnhub({8: 10, 9: 10})
        result = self.fetch(fake)
        self.assertEqual((len(result.items), result.incomplete_dates, fake.calls), (20, [], 1))

    def test_pages_until_everything_is_fetched_without_duplicates(self) -> None:
        result = self.fetch(FakeFinnhub({5: 100, 6: 200, 7: 200, 8: 200, 9: 200, 10: 50}))
        self.assertEqual(len(result.items), 950)
        self.assertEqual(len({i.url for i in result.items}), 950)
        self.assertEqual(result.incomplete_dates, [])

    def test_day_above_the_cap_is_reported_and_older_days_still_fetched(self) -> None:
        result = self.fetch(FakeFinnhub({7: 30, 8: 400, 9: 30}))
        self.assertEqual(result.incomplete_dates, ["2026-01-08"])
        self.assertEqual(len(result.items), 310)

    def test_rate_limit_midway_keeps_partial_results(self) -> None:
        result = self.fetch(FakeFinnhub({6: 200, 7: 200, 8: 200, 9: 200}, fail_after=1))
        self.assertEqual(len(result.items), 250)
        self.assertEqual(result.incomplete_dates, ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08"])

    def test_failure_on_first_request_raises(self) -> None:
        with self.assertRaises(FinAnalysisError):
            self.fetch(FakeFinnhub({}, fail_after=0))


if __name__ == "__main__":
    unittest.main()
