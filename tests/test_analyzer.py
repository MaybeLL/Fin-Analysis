from __future__ import annotations

import unittest

from fin_analysis.core.analyzer import NewsAnalyzer


class LightweightSentimentTests(unittest.TestCase):
    CASES = {
        "Apple beats earnings, stock surges to record high": "positive",
        "Nvidia raises guidance as data center sales jumped": "positive",
        "Analysts upgraded the stock after strong growth": "positive",
        "Company misses earnings, shares tumbled": "negative",
        "Shares plunge on weak guidance": "negative",
        "Tesla recalls 2 million vehicles after fatal crashes": "negative",
        "Intel cuts its full-year forecast": "negative",
        "Company posts record loss": "negative",
        "Profit is not strong": "negative",
        "Results didn't miss expectations": "positive",
        "Apple to report earnings on Thursday": "neutral",
        "Analysts set a price target ahead of earnings": "neutral",
        "Top analysts discuss the company": "neutral",
        "": "neutral",
    }

    def test_labels(self) -> None:
        analyzer = NewsAnalyzer(use_finbert=False)
        for text, expected in self.CASES.items():
            with self.subTest(text=text):
                score, label = analyzer.analyze_sentiment(text)
                self.assertEqual(label, expected, score)
                self.assertTrue(-1.0 <= score <= 1.0)


if __name__ == "__main__":
    unittest.main()
