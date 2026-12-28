from __future__ import annotations

from typing import List, Tuple

from .lexicon import classify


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
        return classify(text)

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

