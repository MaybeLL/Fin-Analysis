from __future__ import annotations

import unittest

from fin_analysis.core.relevance import build_matcher, company_terms


class RelevanceTests(unittest.TestCase):
    def mention(self, symbol: str, name: str | None, title: str, summary: str = "") -> str | None:
        return build_matcher(symbol, name)(title, summary)

    def test_company_terms_drop_legal_suffixes(self) -> None:
        cases = {
            ("AAPL", "Apple Inc."): "Apple",
            ("KO", "The Coca-Cola Company"): "Coca-Cola",
            ("F", "Ford Motor Co"): "Ford",
            ("MMM", "3M Company"): "3M",
            ("T", "AT&T Inc."): "AT&T",
            ("GM", "General Motors Company"): "General Motors",
            ("GOOGL", "Alphabet Inc."): "Google",
            ("TSM", "Taiwan Semiconductor Manufacturing Company Limited"): "TSMC",
        }
        for (symbol, name), expected in cases.items():
            with self.subTest(symbol=symbol):
                self.assertIn(expected, company_terms(symbol, name))

    def test_where_the_company_is_mentioned(self) -> None:
        self.assertEqual(self.mention("AAPL", "Apple Inc.", "Apple's new phone"), "title")
        self.assertEqual(self.mention("AAPL", "Apple Inc.", "Tech rallies", "Led by AAPL."), "summary")
        self.assertIsNone(self.mention("AAPL", "Apple Inc.", "Nike expects no growth", "Sales shrink."))
        self.assertEqual(self.mention("NVDA", "Nvidia Corp", "NVIDIA ships chips"), "title")

    def test_hyphen_is_optional(self) -> None:
        self.assertEqual(self.mention("KO", "The Coca-Cola Company", "Coca Cola raises outlook"), "title")

    def test_ordinary_words_do_not_match(self) -> None:
        self.assertIsNone(self.mention("AAPL", "Apple Inc.", "Pineapple and apple prices rise"))
        self.assertIsNone(self.mention("V", "Visa Inc.", "New visa rules; Plan V fails"))
        self.assertIsNone(self.mention("T", "AT&T Inc.", "Model T turns 100"))

    def test_short_tickers_match_in_ticker_notation(self) -> None:
        for title in ("Buy (T) now", "Why $T fell", "Telecom (NYSE: T) dips"):
            with self.subTest(title=title):
                self.assertEqual(self.mention("T", "AT&T Inc.", title), "title")

    def test_extra_aliases(self) -> None:
        matcher = build_matcher("AAPL", "Apple Inc.", ["iPhone"])
        self.assertEqual(matcher("iPhone sales jump", ""), "title")


if __name__ == "__main__":
    unittest.main()
