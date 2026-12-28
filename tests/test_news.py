from __future__ import annotations

import unittest
from datetime import datetime, timedelta, timezone

from fin_analysis.errors import FinAnalysisError
from tests.support import ServiceTestCase, fetched, news

LIMITED = FinAnalysisError("limit reached", "RATE_LIMITED")


class ServiceTests(ServiceTestCase):
    def test_partial_failure_is_reported_next_to_the_news(self) -> None:
        self.alpha_vantage.side_effect = LIMITED
        self.finnhub.return_value = fetched(news())
        result = self.service.get_news("aapl")
        self.assertEqual(result["symbol"], "AAPL")
        self.assertEqual(result["total_news"], 1)
        self.assertEqual(result["news"][0]["sentiment_label"], "positive")
        self.assertTrue(result["news"][0]["published_at"].endswith("Z"))
        self.assertEqual(result["sources"]["alpha_vantage"]["code"], "RATE_LIMITED")
        self.assertEqual(result["sources"]["finnhub"]["status"], "ok")

    def test_total_failure_raises_instead_of_looking_like_no_news(self) -> None:
        self.alpha_vantage.side_effect = LIMITED
        self.finnhub.side_effect = LIMITED
        with self.assertRaises(FinAnalysisError) as ctx:
            self.service.get_news("AAPL")
        self.assertEqual(ctx.exception.code, "RATE_LIMITED")

    def test_failure_falls_back_to_stored_news(self) -> None:
        self.finnhub.return_value = fetched(news())
        self.service.get_news("AAPL")
        self.alpha_vantage.side_effect = self.finnhub.side_effect = LIMITED
        result = self.service.get_news("AAPL", max_age_minutes=0)
        self.assertEqual(result["total_news"], 1)
        self.assertEqual(result["sources"]["finnhub"]["status"], "error")
        self.assertIsNotNone(result["sources"]["finnhub"]["last_success_at"])

    def test_genuinely_no_news_is_success(self) -> None:
        self.assertEqual(self.service.get_news("AAPL")["news"], [])
        report = self.service.stored_report("AAPL")
        self.assertEqual(report["total_news"], 0)
        self.assertIsNone(report["average_sentiment_score"])

    def test_fresh_results_are_cached_until_a_wider_window_is_requested(self) -> None:
        self.service.get_news("AAPL", days=7)
        cached = self.service.get_news("AAPL", days=3)
        self.assertEqual(cached["sources"]["finnhub"]["status"], "cached")
        self.assertEqual(self.finnhub.call_count, 1)
        self.service.get_news("AAPL", days=14)
        self.assertEqual(self.finnhub.call_count, 2)

    def test_limit_does_not_change_total(self) -> None:
        self.finnhub.return_value = fetched(*(news(url=f"https://example.com/{i}") for i in range(3)))
        result = self.service.get_news("AAPL", limit=2)
        self.assertEqual((len(result["news"]), result["total_news"]), (2, 3))

    def test_report_requires_a_previous_collection(self) -> None:
        with self.assertRaises(FinAnalysisError) as ctx:
            self.service.stored_report("AAPL")
        self.assertEqual(ctx.exception.code, "NOT_COLLECTED")

    def test_stored_report_can_look_back_further_than_one_fetch(self) -> None:
        self.finnhub.return_value = fetched(news())
        self.service.get_news("AAPL")
        self.assertEqual(self.service.stored_report("AAPL", 90)["total_news"], 1)

    def test_unrelated_news_is_counted_but_not_returned_or_scored(self) -> None:
        self.finnhub.return_value = fetched(news(), news("Nike shares plunge", "https://example.com/2"))
        result = self.service.get_news("AAPL")
        self.assertEqual([n["title"] for n in result["news"]], ["Apple beats estimates"])
        self.assertEqual(result["news"][0]["mentioned_in"], "title")
        self.assertEqual((result["total_news"], result["relevance"]["unrelated_news"]), (1, 1))
        self.assertEqual(self.service.get_sentiment_report("AAPL")["sentiment_distribution"]["negative"], 0)
        self.assertEqual(self.service.get_news("AAPL", include_unrelated=True)["total_news"], 2)
        self.profile.assert_called_once()

    def test_news_is_not_filtered_when_the_company_name_is_unknown(self) -> None:
        self.profile.return_value = {"name": None}
        self.finnhub.return_value = fetched(news("Stocks rally"))
        result = self.service.get_news("SPY")
        self.assertEqual(result["total_news"], 1)
        self.assertFalse(result["relevance"]["filtered"])

    def test_company_lookup_failure_does_not_lose_news(self) -> None:
        self.profile.side_effect = LIMITED
        self.finnhub.return_value = fetched(news())
        self.assertEqual(self.service.get_news("AAPL")["total_news"], 1)

    def test_incomplete_dates_survive_caching_and_respect_the_window(self) -> None:
        today = datetime.now(timezone.utc).date()
        recent, older = str(today - timedelta(days=1)), str(today - timedelta(days=6))
        self.finnhub.return_value = fetched(news(), incomplete_dates=[older, recent])
        self.assertEqual(self.service.get_news("AAPL")["sources"]["finnhub"]["incomplete_dates"], [older, recent])
        cached = self.service.get_news("AAPL", days=2)["sources"]["finnhub"]
        self.assertEqual((cached["status"], cached["incomplete_dates"]), ("cached", [recent]))
        stored = self.service.stored_report("AAPL")["sources"]["finnhub"]
        self.assertEqual(stored["incomplete_dates"], [older, recent])

    def test_rejects_bad_input_before_fetching(self) -> None:
        for kwargs in ({"symbol": "../x"}, {"symbol": "AAPL", "days": 0}, {"symbol": "AAPL", "limit": 0}):
            with self.subTest(kwargs=kwargs), self.assertRaises(FinAnalysisError) as ctx:
                self.service.get_news(**kwargs)
            self.assertEqual(ctx.exception.code, "BAD_INPUT")
        self.finnhub.assert_not_called()


class DefaultProviderTests(ServiceTestCase):
    def test_alpha_vantage_news_is_opt_in(self) -> None:
        self.context.config.pop("news_providers")
        self.assertEqual(list(self.service.get_news("AAPL")["sources"]), ["finnhub"])
        self.alpha_vantage.assert_not_called()

    def test_invalid_provider_list(self) -> None:
        self.context.config["news_providers"] = ["nope"]
        with self.assertRaises(FinAnalysisError) as ctx:
            self.service.get_news("AAPL")
        self.assertEqual(ctx.exception.code, "BAD_CONFIG")


class NoKeyTests(ServiceTestCase):
    keys = {"ALPHA_VANTAGE_API_KEY": "", "FINNHUB_API_KEY": ""}

    def test_missing_keys(self) -> None:
        with self.assertRaises(FinAnalysisError) as ctx:
            self.service.get_news("AAPL")
        self.assertEqual(ctx.exception.code, "NO_API_KEY")


if __name__ == "__main__":
    unittest.main()
