from __future__ import annotations

from typing import List, Tuple


class NewsAnalyzer:
    def __init__(self, use_finbert: bool = True, cache_dir: str = "./models"):
        self.finbert_model = None
        self.finbert_tokenizer = None
        self.use_finbert = use_finbert
        self.cache_dir = cache_dir
        self.analysis_method = "auto"  # auto, finbert, lightweight

        if self.use_finbert:
            self._init_finbert()

    def _init_finbert(self):
        try:
            import torch  # noqa: F401
            import transformers  # noqa: F401
            from transformers import AutoTokenizer, AutoModelForSequenceClassification
            import os

            os.makedirs(self.cache_dir, exist_ok=True)
            model_name = "ProsusAI/finbert"

            self.finbert_tokenizer = AutoTokenizer.from_pretrained(
                model_name, cache_dir=self.cache_dir, trust_remote_code=False, local_files_only=False
            )
            self.finbert_model = AutoModelForSequenceClassification.from_pretrained(
                model_name,
                cache_dir=self.cache_dir,
                trust_remote_code=False,
                local_files_only=False,
                ignore_mismatched_sizes=True,
            )
            self.finbert_model.eval()
        except Exception:
            self.finbert_model = None
            self.finbert_tokenizer = None

    def set_analysis_method(self, method: str):
        if method in ["auto", "finbert", "lightweight"]:
            self.analysis_method = method

    def get_analysis_method(self) -> str:
        return self.analysis_method

    def analyze_sentiment_with_finbert(self, text: str) -> Tuple[float, str]:
        try:
            import torch

            max_length = 512
            if len(text) > max_length:
                text = text[:max_length]

            inputs = self.finbert_tokenizer(
                text, return_tensors="pt", truncation=True, padding=True, max_length=max_length
            )
            with torch.no_grad():
                outputs = self.finbert_model(**inputs)
                predictions = torch.nn.functional.softmax(outputs.logits, dim=-1)

            neg_score = predictions[0][0].item()
            neu_score = predictions[0][1].item()
            pos_score = predictions[0][2].item()

            polarity = pos_score - neg_score
            if pos_score > max(neg_score, neu_score):
                label = "positive"
            elif neg_score > max(pos_score, neu_score):
                label = "negative"
            else:
                label = "neutral"
            return polarity, label
        except Exception:
            return self.analyze_sentiment_fallback(text)

    def analyze_sentiment_fallback(self, text: str) -> Tuple[float, str]:
        try:
            from textblob import TextBlob

            blob = TextBlob(text)
            polarity = blob.sentiment.polarity
            if polarity > 0.1:
                label = "positive"
            elif polarity < -0.1:
                label = "negative"
            else:
                label = "neutral"
            return polarity, label
        except Exception:
            return self._lightweight_financial_analysis(text)

    def _lightweight_financial_analysis(self, text: str) -> Tuple[float, str]:
        import re

        positive_words = {
            'bullish', 'bull', 'rally', 'surge', 'soar', 'climb', 'rise', 'gain', 'up',
            'growth', 'profit', 'earnings', 'beat', 'exceed', 'outperform', 'strong',
            'robust', 'solid', 'healthy', 'positive', 'optimistic', 'confident',
            'breakthrough', 'success', 'expansion', 'milestone', 'record', 'high',
            'upgrade', 'buy', 'overweight', 'recommend', 'target', 'upside'
        }
        negative_words = {
            'bearish', 'bear', 'crash', 'plunge', 'plummet', 'fall', 'drop', 'decline',
            'loss', 'losses', 'down', 'weak', 'poor', 'disappointing', 'miss', 'below',
            'underperform', 'concern', 'worry', 'fear', 'risk', 'threat', 'challenge',
            'pressure', 'struggle', 'difficulty', 'problem', 'issue', 'negative',
            'pessimistic', 'cautious', 'downgrade', 'sell', 'underweight', 'avoid'
        }
        high_weight_positive = {'surge', 'soar', 'skyrocket', 'breakthrough', 'record', 'beat', 'exceed'}
        high_weight_negative = {'crash', 'plunge', 'plummet', 'collapse', 'devastating', 'disaster'}

        text_lower = text.lower()
        words = re.findall(r"\b\w+\b", text_lower)
        if not words:
            return 0.0, "neutral"

        positive_score = 0.0
        negative_score = 0.0
        for w in words:
            if w in positive_words:
                positive_score += 2.0 if w in high_weight_positive else 1.0
            elif w in negative_words:
                negative_score += 2.0 if w in high_weight_negative else 1.0

        if re.search(r"\d+%", text):
            if positive_score > negative_score:
                positive_score *= 1.3
            elif negative_score > positive_score:
                negative_score *= 1.3
        if re.search(r"\$\d+|\d+\.\d+[BMK]?", text):
            positive_score *= 1.1
            negative_score *= 1.1

        negation_patterns = [r"\bnot\s+(\w+)", r"\bno\s+(\w+)", r"\bnever\s+(\w+)"]
        for pattern in negation_patterns:
            for m in re.findall(pattern, text_lower):
                if m in positive_words:
                    positive_score -= 1.5
                    negative_score += 1.0

        total = len(words)
        normalized_positive = positive_score / total
        normalized_negative = negative_score / total
        polarity = max(-1.0, min(1.0, (normalized_positive - normalized_negative) * 2))

        if polarity > 0.15:
            label = "positive"
        elif polarity < -0.15:
            label = "negative"
        else:
            label = "neutral"
        return polarity, label

    def analyze_sentiment(self, text: str) -> Tuple[float, str]:
        method = self.analysis_method
        if method == "finbert":
            if self.finbert_model is not None and self.finbert_tokenizer is not None:
                return self.analyze_sentiment_with_finbert(text)
            return self._lightweight_financial_analysis(text)
        elif method == "lightweight":
            return self._lightweight_financial_analysis(text)
        else:
            if self.finbert_model is not None and self.finbert_tokenizer is not None:
                return self.analyze_sentiment_with_finbert(text)
            return self._lightweight_financial_analysis(text)

    def extract_keywords(self, text: str) -> List[str]:
        try:
            from textblob import TextBlob
            blob = TextBlob(text)
            words = [w.lower() for w in blob.words if len(w) > 3]
            return list(set(words))
        except Exception:
            import re
            words = re.findall(r"\b\w{4,}\b", text.lower())
            return list(set(words))

