"""Quotes, fundamentals and earnings, using trimmed real Finnhub responses."""

from __future__ import annotations

import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import Mock, patch

from fin_analysis.core import finnhub
from fin_analysis.earnings import get_earnings
from fin_analysis.errors import FinAnalysisError
from fin_analysis.fundamentals import get_fundamentals
from fin_analysis.quotes import get_quote
from tests.support import ServiceTestCase

QUOTE = {"c": 345.67, "d": 3.24, "dp": 0.9462, "h": 345.83, "l": 342.6, "o": 343.575, "pc": 342.43, "t": 1798146000}
UNKNOWN_QUOTE = {"c": 0, "d": None, "dp": None, "h": 0, "l": 0, "o": 0, "pc": 0, "t": 0}
CLOSED = {"exchange": "US", "holiday": None, "isOpen": False, "session": "overnight", "t": 1798441897}
APPLE = {"name": "Apple Inc.", "currency": "USD", "estimateCurrency": "USD", "finnhubIndustry": "Technology"}
METRICS = {
    "metric": {
        "marketCapitalization": 5023339.5, "enterpriseValue": 5067145.5, "peTTM": 38.0052, "psTTM": 10.4908,
        "netProfitMarginTTM": 27.6, "revenueGrowthTTMYoy": 15.06, "roeTTM": 127.61, "beta": 1.0933,
        "52WeekHigh": 360.83, "52WeekHighDate": "2026-11-13", "52WeekLow": 243.42, "52WeekLowDate": "2026-01-20",
        "52WeekPriceReturnDaily": 26.2445,
    },
    "series": {"quarterly": {
        "eps": [{"period": "2026-09-26", "v": 2.0991}, {"period": "2026-06-27", "v": 2.0244}],
        "salesPerShare": [{"period": "2026-09-26", "v": 7.8246}, {"period": "2026-06-27", "v": 7.4359}],
        "netMargin": [{"period": "2026-09-26", "v": 0.2683}, {"period": "2026-06-27", "v": 0.2723}],
        "fcfMargin": [{"period": "2026-06-27", "v": 0.2917}],
    }},
}
REAL_FETCH_PROFILE = finnhub.fetch_profile  # ServiceTestCase replaces it
LIMITED = FinAnalysisError("limit reached", "RATE_LIMITED")


def day(offset: int) -> str:
    return (datetime.now(timezone.utc).date() + timedelta(days=offset)).isoformat()


class MarketDataTestCase(ServiceTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.api: dict[str, object] = {
            "quote": QUOTE, "stock/market-status": CLOSED, "stock/profile2": APPLE, "stock/metric": METRICS,
            "stock/earnings": [], "calendar/earnings": {"earningsCalendar": []},
        }
        self.calls: list[str] = []
        self.start(patch.object(finnhub, "_get", self._respond))
        self.start(patch.object(finnhub, "fetch_profile", REAL_FETCH_PROFILE))

    def _respond(self, path: str, _api_key: str, **_params):
        self.calls.append(path)
        result = self.api[path]
        if isinstance(result, Exception):
            raise result
        return result

    def assert_code(self, code: str, query, symbol: str = "AAPL", **kwargs) -> None:
        with self.assertRaises(FinAnalysisError) as ctx:
            query(self.context, symbol, **kwargs)
        self.assertEqual(ctx.exception.code, code)


class QuoteTests(MarketDataTestCase):
    def test_quote(self) -> None:
        result = get_quote(self.context, "aapl")
        self.assertEqual((result["symbol"], result["price"], result["change_percent"]), ("AAPL", 345.67, 0.9462))
        self.assertEqual(result["as_of"], "2026-12-24T21:00:00Z")
        self.assertEqual(result["market"]["is_open"], False)
        self.assertEqual(result["source"]["status"], "ok")

    def test_unknown_symbol_is_an_error_not_a_zero_price(self) -> None:
        self.api["quote"] = UNKNOWN_QUOTE
        self.assert_code("NO_DATA", get_quote, "ZZZZQ")

    def test_cached_until_max_age(self) -> None:
        get_quote(self.context, "AAPL")
        self.assertEqual(get_quote(self.context, "AAPL")["source"]["status"], "cached")
        self.assertEqual(self.calls.count("quote"), 1)
        get_quote(self.context, "AAPL", max_age_minutes=0)
        self.assertEqual(self.calls.count("quote"), 2)

    def test_failure_returns_old_quote_marked_stale(self) -> None:
        get_quote(self.context, "AAPL")
        self.api["quote"] = LIMITED
        source = get_quote(self.context, "AAPL", max_age_minutes=0)["source"]
        self.assertEqual((source["status"], source["code"]), ("stale", "RATE_LIMITED"))

    def test_failure_without_stored_data_raises(self) -> None:
        self.api["quote"] = LIMITED
        self.assert_code("RATE_LIMITED", get_quote)

    def test_market_status_failure_does_not_lose_the_quote(self) -> None:
        self.api["stock/market-status"] = LIMITED
        result = get_quote(self.context, "AAPL")
        self.assertEqual((result["price"], result["market"]), (345.67, None))


class FundamentalsTests(MarketDataTestCase):
    def test_metrics_and_trend(self) -> None:
        result = get_fundamentals(self.context, "AAPL")
        self.assertEqual((result["name"], result["currency"]), ("Apple Inc.", "USD"))
        self.assertEqual(result["valuation"]["pe_ttm"], 38.0052)
        self.assertEqual(result["valuation"]["market_cap_millions"], 5023339.5)
        self.assertEqual(result["price"]["week_52_high"], 360.83)
        self.assertEqual(result["warnings"], [])
        latest, previous = result["quarterly_trend"]
        self.assertEqual((latest["period_end"], latest["eps"], latest["net_margin_percent"]), ("2026-09-26", 2.0991, 26.83))
        # Series are joined by date: the newest free-cash-flow value belongs to the older quarter.
        self.assertIsNone(latest["fcf_margin_percent"])
        self.assertEqual(previous["fcf_margin_percent"], 29.17)

    def test_foreign_reporter_has_no_ambiguous_amounts(self) -> None:
        self.api["stock/profile2"] = {**APPLE, "name": "TSMC", "currency": "TWD"}
        result = get_fundamentals(self.context, "TSM")
        self.assertIsNone(result["valuation"]["market_cap_millions"])
        self.assertIsNone(result["price"]["week_52_high"])
        self.assertIsNone(result["price"]["return_52_week_percent"])
        self.assertEqual(result["valuation"]["pe_ttm"], 38.0052)
        self.assertIn("TWD", " ".join(result["warnings"]))

    def test_other_share_class_is_detected_from_the_price(self) -> None:
        self.api["quote"] = {**QUOTE, "c": 5.8784}
        result = get_fundamentals(self.context, "BRK.B")
        self.assertIsNone(result["price"]["week_52_high"])
        self.assertIsNone(result["quarterly_trend"][0]["eps"])
        self.assertEqual(result["quarterly_trend"][0]["net_margin_percent"], 26.83)
        self.assertEqual(result["valuation"]["market_cap_millions"], 5023339.5)
        self.assertTrue(result["warnings"])

    def test_lenders_have_no_revenue_based_metrics(self) -> None:
        self.api["stock/metric"] = {**METRICS, "series": {"quarterly": {"peTTM": [{"period": "2026-09-30", "v": 13}]}}}
        result = get_fundamentals(self.context, "JPM")
        self.assertIsNone(result["growth"]["revenue_ttm_yoy_percent"])
        self.assertIsNone(result["valuation"]["ps_ttm"])
        self.assertIsNone(result["profitability"]["net_margin_percent"])
        self.assertEqual(result["profitability"]["roe_percent"], 127.61)
        self.assertEqual(result["quarterly_trend"], [])
        self.assertTrue(result["warnings"])

    def test_fund_has_price_data_only(self) -> None:
        self.api["stock/profile2"] = {}
        self.api["stock/metric"] = {"metric": {"beta": 1.01, "52WeekHigh": 360.0, "52WeekLow": 300.0}, "series": {}}
        result = get_fundamentals(self.context, "SPY")
        self.assertEqual((result["price"]["beta"], result["price"]["week_52_high"]), (1.01, 360.0))
        self.assertIsNone(result["valuation"]["pe_ttm"])

    def test_unknown_symbol(self) -> None:
        self.api.update({"stock/metric": {"metric": {}, "series": {}}, "stock/profile2": {}, "quote": UNKNOWN_QUOTE})
        self.assert_code("NO_DATA", get_fundamentals, "ZZZZQ")

    def test_price_figures_are_withheld_when_they_cannot_be_checked(self) -> None:
        self.api["quote"] = LIMITED
        result = get_fundamentals(self.context, "AAPL")
        self.assertIsNone(result["price"]["week_52_high"])
        self.assertEqual(result["valuation"]["pe_ttm"], 38.0052)
        self.assertTrue(result["warnings"])


class EarningsTests(MarketDataTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.api["stock/earnings"] = [
            {"actual": 2.1, "estimate": 2.0263, "period": "2026-09-30", "quarter": 4, "surprise": 0.0737,
             "surprisePercent": 3.6372, "symbol": "AAPL", "year": 2026},
            {"actual": 1.91, "estimate": 1.9271, "period": "2026-06-30", "quarter": 3, "surprise": -0.0171,
             "surprisePercent": -0.8873, "symbol": "AAPL", "year": 2026},
        ]

    def entry(self, offset: int, quarter: int, year: int = 2027, **values) -> dict:
        return {"date": day(offset), "hour": "amc", "quarter": quarter, "year": year, "epsEstimate": 2.9,
                "epsActual": None, "revenueEstimate": 159589200612, "revenueActual": None, **values}

    def test_history_and_earliest_upcoming_report(self) -> None:
        reported = self.entry(-10, 4, 2026, epsActual=2.1, revenueActual=113e9, revenueEstimate=110e9)
        self.api["calendar/earnings"] = {"earningsCalendar": [self.entry(110, 2), self.entry(30, 1), reported]}
        result = get_earnings(self.context, "AAPL")
        upcoming = result["next_report"]
        self.assertEqual((upcoming["date"], upcoming["fiscal_quarter"]), (day(30), 1))
        self.assertEqual(upcoming["timing"], "after market close")
        self.assertEqual([q["beat"] for q in result["history"]], [True, False])
        self.assertEqual(result["history"][0]["revenue_actual"], 113e9)
        self.assertIsNone(result["history"][1]["revenue_actual"])

    def test_warns_when_eps_cannot_be_compared_with_the_price(self) -> None:
        self.assertEqual(get_earnings(self.context, "AAPL")["warnings"], [])
        self.api["quote"] = {**QUOTE, "c": 1.5}
        self.assertIn("share class", get_earnings(self.context, "BRK.B")["warnings"][0])
        self.api["stock/profile2"] = {**APPLE, "currency": "TWD", "estimateCurrency": "TWD"}
        self.assertIn("TWD", get_earnings(self.context, "TSM")["warnings"][0])

    def test_no_upcoming_report(self) -> None:
        result = get_earnings(self.context, "AAPL")
        self.assertIsNone(result["next_report"])
        self.assertEqual(len(result["history"]), 2)

    def test_missing_estimate_is_not_a_miss(self) -> None:
        self.api["stock/earnings"] = [{"actual": 1.0, "estimate": None, "period": "2026-09-30", "quarter": 3, "year": 2026}]
        self.assertIsNone(get_earnings(self.context, "AAPL")["history"][0]["beat"])

    def test_no_data(self) -> None:
        self.api["stock/earnings"] = []
        self.assert_code("NO_DATA", get_earnings, "SPY")


class SharedBehaviourTests(MarketDataTestCase):
    def test_bad_input_is_rejected_before_fetching(self) -> None:
        for query in (get_quote, get_fundamentals, get_earnings):
            self.assert_code("BAD_INPUT", query, "../x")
            self.assert_code("BAD_INPUT", query, "AAPL", max_age_minutes=-1)
        self.assertEqual(self.calls, [])

    def test_malformed_response(self) -> None:
        self.api.update({"quote": [], "stock/metric": {"metric": None}, "stock/earnings": {}})
        for query in (get_quote, get_fundamentals, get_earnings):
            self.assert_code("PROVIDER_ERROR", query)


class NoKeyTests(ServiceTestCase):
    keys = {"ALPHA_VANTAGE_API_KEY": "", "FINNHUB_API_KEY": ""}

    def test_missing_key(self) -> None:
        self.start(patch.object(finnhub, "_get", Mock(side_effect=AssertionError("must not be called"))))
        for query in (get_quote, get_fundamentals, get_earnings):
            with self.assertRaises(FinAnalysisError) as ctx:
                query(self.context, "AAPL")
            self.assertEqual(ctx.exception.code, "NO_API_KEY")


if __name__ == "__main__":
    unittest.main()
