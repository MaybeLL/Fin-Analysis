from __future__ import annotations

import unittest
from datetime import date, timedelta
from unittest.mock import Mock, patch

from fin_analysis.core import alpha_vantage, http
from fin_analysis.errors import FinAnalysisError
from fin_analysis.history import get_price_history
from tests.support import ServiceTestCase

# The real message also mentions premium endpoints, which must not read as "paid data".
BURST = {"Information": "Thank you for using Alpha Vantage! Please consider spreading out your free API requests more "
                        "sparingly (1 request per second). You may subscribe to any of the premium plans to lift the "
                        "free key rate limit (25 requests per day), raise the per-second burst limit, and instantly "
                        "unlock all premium endpoints"}


def bars(closes: list[float], start: date = date(2026, 1, 1)) -> dict:
    """Alpha Vantage daily bars, newest first like the real API."""
    rows = {
        (start + timedelta(days=i)).isoformat(): {
            "1. open": str(c), "2. high": str(c + 1), "3. low": str(c - 1), "4. close": str(c), "5. volume": "100",
        } for i, c in enumerate(closes)
    }
    return {"Time Series (Daily)": dict(reversed(rows.items()))}


def week(close: str, adjusted: str) -> dict:
    return {"1. open": close, "2. high": close, "3. low": close, "4. close": close,
            "5. adjusted close": adjusted, "6. volume": "100", "7. dividend amount": "0"}


class HistoryTests(ServiceTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.responses: dict[str, list] = {}
        self.calls: list[str] = []
        self.sleep = Mock()
        self.start(patch.object(http.requests, "get", self._get))
        self.start(patch.object(alpha_vantage.time, "sleep", self.sleep))

    def _get(self, _url, params, **_kwargs) -> Mock:
        self.calls.append(params["function"])
        queue = self.responses[params["function"]]
        return Mock(status_code=200, json=Mock(return_value=queue.pop(0) if len(queue) > 1 else queue[0]))

    def test_daily_summary(self) -> None:
        self.responses["TIME_SERIES_DAILY"] = [bars([100, 110, 99, 105, 108, 110])]
        result = get_price_history(self.context, "aapl")
        self.assertEqual((result["symbol"], result["interval"], len(result["prices"])), ("AAPL", "daily", 6))
        self.assertEqual([p["date"] for p in result["prices"]][:2], ["2026-01-01", "2026-01-02"])
        summary = result["summary"]
        self.assertEqual((summary["start_date"], summary["end_date"], summary["change_percent"]), ("2026-01-01", "2026-01-06", 10.0))
        self.assertEqual((summary["high"], summary["high_date"], summary["low"]), (111, "2026-01-02", 98))
        self.assertEqual(summary["max_drawdown_percent"], -10.0)
        self.assertEqual(result["returns_percent"]["5_days"], 10.0)
        self.assertIsNone(result["returns_percent"]["21_days"])
        self.assertEqual(self.calls, ["TIME_SERIES_DAILY"])

    def test_limit_shortens_prices_but_not_returns(self) -> None:
        self.responses["TIME_SERIES_DAILY"] = [bars([100, 110, 99, 105, 108, 110])]
        result = get_price_history(self.context, "AAPL", limit=2)
        self.assertEqual([p["close"] for p in result["prices"]], [108, 110])
        self.assertEqual(result["returns_percent"]["5_days"], 10.0)

    def test_split_does_not_look_like_a_crash(self) -> None:
        self.responses["TIME_SERIES_DAILY"] = [bars([1000, 1010, 102, 103])]
        self.responses["SPLITS"] = [{"data": [{"effective_date": "2026-01-03", "split_factor": "10.0000"}]}]
        result = get_price_history(self.context, "AAPL")
        self.assertEqual([p["close"] for p in result["prices"]], [100, 101, 102, 103])
        self.assertEqual(result["prices"][0]["volume"], 1000)
        self.assertEqual(result["warnings"], [])

    def test_already_adjusted_prices_are_not_adjusted_twice(self) -> None:
        self.responses["TIME_SERIES_DAILY"] = [bars([100, 101, 70, 71])]
        self.responses["SPLITS"] = [{"data": [{"effective_date": "2026-01-02", "split_factor": "10.0000"}]}]
        result = get_price_history(self.context, "AAPL")
        self.assertEqual([p["close"] for p in result["prices"]], [100, 101, 70, 71])

    def test_unverified_jump_is_flagged(self) -> None:
        self.responses["TIME_SERIES_DAILY"] = [bars([1000, 100])]
        self.responses["SPLITS"] = [{"Information": "This is a premium endpoint."}]
        self.assertTrue(get_price_history(self.context, "AAPL")["warnings"])

    def test_weekly_prices_are_adjusted(self) -> None:
        self.responses["TIME_SERIES_WEEKLY_ADJUSTED"] = [{"Weekly Adjusted Time Series": {
            "2026-01-09": week("110", "110"), "2026-01-02": week("1000", "100"),
        }}]
        result = get_price_history(self.context, "AAPL", interval="weekly")
        self.assertEqual([p["close"] for p in result["prices"]], [100, 110])
        self.assertEqual(result["prices"][0]["high"], 100)

    def test_burst_limit_is_retried(self) -> None:
        self.responses["TIME_SERIES_DAILY"] = [BURST, bars([100, 101])]
        self.assertEqual(len(get_price_history(self.context, "AAPL")["prices"]), 2)
        self.sleep.assert_called_once()

    def test_retries_are_bounded(self) -> None:
        self.responses["TIME_SERIES_DAILY"] = [BURST]
        self.assert_code("RATE_LIMITED", "AAPL")
        self.assertEqual(len(self.calls), alpha_vantage.BURST_ATTEMPTS)

    def test_unknown_symbol_and_bad_input(self) -> None:
        self.responses["TIME_SERIES_DAILY"] = [{"Error Message": "Invalid API call. Please retry"}]
        self.assert_code("NO_DATA", "ZZZZQ")
        self.assert_code("BAD_INPUT", "AAPL", interval="hourly")
        self.assert_code("BAD_INPUT", "AAPL", limit=101)

    def test_cached(self) -> None:
        self.responses["TIME_SERIES_DAILY"] = [bars([100, 101])]
        get_price_history(self.context, "AAPL")
        self.assertEqual(get_price_history(self.context, "AAPL")["source"]["status"], "cached")
        self.assertEqual(len(self.calls), 1)

    def assert_code(self, code: str, symbol: str, **kwargs) -> None:
        with self.assertRaises(FinAnalysisError) as ctx:
            get_price_history(self.context, symbol, **kwargs)
        self.assertEqual(ctx.exception.code, code)


if __name__ == "__main__":
    unittest.main()
