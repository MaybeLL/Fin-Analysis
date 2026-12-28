"""Word lists and scoring for the dependency-free sentiment heuristic.

Words that are common in neutral headlines ("earnings", "target", "high", "up")
are deliberately absent; they only count as part of a phrase.
"""

from __future__ import annotations

import re
from typing import Tuple


def _words(text: str) -> frozenset[str]:
    return frozenset(text.split())


POSITIVE = _words("""
    bullish rally rallies rallied rallying surge surges surged surging soar soars soared soaring
    skyrocket skyrockets skyrocketed climb climbs climbed climbing rise rises rose rising
    gain gains gained gaining jump jumps jumped jumping rebound rebounds rebounded
    growth grow grows grew growing profitable beat beats beating exceed exceeds exceeded
    tops topped outperform outperforms outperformed strong stronger strongest robust solid healthy
    positive optimistic optimism confident breakthrough success successful milestone
    upgrade upgrades upgraded overweight upside
""")
NEGATIVE = _words("""
    bearish crash crashes crashed plunge plunges plunged plunging plummet plummets plummeted
    tumble tumbles tumbled tumbling slump slumps slumped sink sinks sank slide slides slid
    collapse collapses collapsed fall falls fell falling drop drops dropped dropping
    decline declines declined declining loss losses weak weaker weakness poor disappoint disappoints
    disappointed disappointing miss misses missed underperform underperforms underperformed
    concern concerns worry worries worried fear fears threat threats struggle struggles struggled struggling
    negative pessimistic downgrade downgrades downgraded underweight downside
    recall recalls recalled lawsuit lawsuits sued probe investigation fraud bankruptcy layoffs fatal
    devastating disaster
""")
STRONG = _words("""
    surge surges surged surging soar soars soared soaring skyrocket skyrockets skyrocketed beat beats
    crash crashes crashed plunge plunges plunged plunging plummet plummets plummeted
    collapse collapses collapsed fraud bankruptcy devastating disaster
""")
NEGATIONS = _words("not no never without cannot")
NEGATION_WINDOW = 3

_OUTLOOK = (
    r"(?:\s+(?:its|their|the|full-year|annual|quarterly|revenue|profit|sales|earnings)){0,3}"
    r"\s+(?:guidance|forecasts?|outlook|dividends?|estimates|price\s+target)\b"
)
POSITIVE_PHRASES = (
    re.compile(r"\b(?:raise[sd]?|raising|lift(?:s|ed)?|hike[sd]?|boost(?:s|ed)?)" + _OUTLOOK),
    re.compile(r"\brecord\s+(?:high|profits?|revenues?|earnings|sales)\b"),
)
NEGATIVE_PHRASES = (
    re.compile(r"\b(?:cut|cuts|cutting|lower(?:s|ed)|slash(?:es|ed)?|trim(?:s|med)?|suspend(?:s|ed)?)" + _OUTLOOK),
)
PHRASE_WEIGHT = 2.0


def score_text(text: str) -> float:
    """Score text in (-1, 1); one weak signal gives 0.5, conflicting ones cancel out."""
    lowered = text.lower().replace("’", "'")
    positive = PHRASE_WEIGHT * sum(len(p.findall(lowered)) for p in POSITIVE_PHRASES)
    negative = PHRASE_WEIGHT * sum(len(p.findall(lowered)) for p in NEGATIVE_PHRASES)

    # Clauses are scored separately so a negation cannot reach across punctuation.
    for clause in re.split(r"[.,;:!?]\s", lowered):
        tokens = re.findall(r"[a-z]+(?:'[a-z]+)?", clause)
        for index, token in enumerate(tokens):
            if token not in POSITIVE and token not in NEGATIVE:
                continue
            weight = 2.0 if token in STRONG else 1.0
            before = tokens[max(0, index - NEGATION_WINDOW):index]
            negated = any(t in NEGATIONS or t.endswith("n't") for t in before)
            if (token in POSITIVE) != negated:
                positive += weight
            else:
                negative += weight
    return (positive - negative) / (positive + negative + 1.0)


def classify(text: str, threshold: float = 0.15) -> Tuple[float, str]:
    score = score_text(text)
    if score > threshold:
        return score, "positive"
    if score < -threshold:
        return score, "negative"
    return score, "neutral"
