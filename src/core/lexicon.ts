/**
 * Word lists and scoring for the sentiment heuristic.
 *
 * Words that are common in neutral headlines ("earnings", "target", "high", "up")
 * are deliberately absent; they only count as part of a phrase.
 */

import type { SentimentLabel } from "./models.js";

const words = (text: string) => new Set(text.trim().split(/\s+/));

const POSITIVE = words(`
  bullish rally rallies rallied rallying surge surges surged surging soar soars soared soaring
  skyrocket skyrockets skyrocketed climb climbs climbed climbing rise rises rose rising
  gain gains gained gaining jump jumps jumped jumping rebound rebounds rebounded
  growth grow grows grew growing profitable beat beats beating exceed exceeds exceeded
  tops topped outperform outperforms outperformed strong stronger strongest robust solid healthy
  positive optimistic optimism confident breakthrough success successful milestone
  upgrade upgrades upgraded overweight upside
`);
const NEGATIVE = words(`
  bearish crash crashes crashed plunge plunges plunged plunging plummet plummets plummeted
  tumble tumbles tumbled tumbling slump slumps slumped sink sinks sank slide slides slid
  collapse collapses collapsed fall falls fell falling drop drops dropped dropping
  decline declines declined declining loss losses weak weaker weakness poor disappoint disappoints
  disappointed disappointing miss misses missed underperform underperforms underperformed
  concern concerns worry worries worried fear fears threat threats struggle struggles struggled struggling
  negative pessimistic downgrade downgrades downgraded underweight downside
  recall recalls recalled lawsuit lawsuits sued probe investigation fraud bankruptcy layoffs fatal
  devastating disaster
`);
const STRONG = words(`
  surge surges surged surging soar soars soared soaring skyrocket skyrockets skyrocketed beat beats
  crash crashes crashed plunge plunges plunged plunging plummet plummets plummeted
  collapse collapses collapsed fraud bankruptcy devastating disaster
`);
const NEGATIONS = words("not no never without cannot");
const NEGATION_WINDOW = 3;

const OUTLOOK =
  String.raw`(?:\s+(?:its|their|the|full-year|annual|quarterly|revenue|profit|sales|earnings)){0,3}` +
  String.raw`\s+(?:guidance|forecasts?|outlook|dividends?|estimates|price\s+target)\b`;
const POSITIVE_PHRASES = [
  new RegExp(String.raw`\b(?:raise[sd]?|raising|lift(?:s|ed)?|hike[sd]?|boost(?:s|ed)?)` + OUTLOOK, "g"),
  /\brecord\s+(?:high|profits?|revenues?|earnings|sales)\b/g,
];
const NEGATIVE_PHRASES = [
  new RegExp(
    String.raw`\b(?:cut|cuts|cutting|lower(?:s|ed)|slash(?:es|ed)?|trim(?:s|med)?|suspend(?:s|ed)?)` + OUTLOOK,
    "g",
  ),
];
const PHRASE_WEIGHT = 2;
const THRESHOLD = 0.15;

const countMatches = (text: string, patterns: RegExp[]) =>
  patterns.reduce((sum, pattern) => sum + (text.match(pattern)?.length ?? 0), 0);

/** Score text in (-1, 1); one weak signal gives 0.5, conflicting ones cancel out. */
function scoreText(text: string): number {
  const lowered = text.toLowerCase().replaceAll("’", "'");
  let positive = PHRASE_WEIGHT * countMatches(lowered, POSITIVE_PHRASES);
  let negative = PHRASE_WEIGHT * countMatches(lowered, NEGATIVE_PHRASES);

  // Clauses are scored separately so a negation cannot reach across punctuation.
  for (const clause of lowered.split(/[.,;:!?]\s/)) {
    const tokens = clause.match(/[a-z]+(?:'[a-z]+)?/g) ?? [];
    for (const [index, token] of tokens.entries()) {
      if (!POSITIVE.has(token) && !NEGATIVE.has(token)) continue;
      const weight = STRONG.has(token) ? 2 : 1;
      const before = tokens.slice(Math.max(0, index - NEGATION_WINDOW), index);
      const negated = before.some((t) => NEGATIONS.has(t) || t.endsWith("n't"));
      if (POSITIVE.has(token) !== negated) positive += weight;
      else negative += weight;
    }
  }
  return (positive - negative) / (positive + negative + 1);
}

export function classify(text: string): { score: number; label: SentimentLabel } {
  const score = scoreText(text);
  const label = score > THRESHOLD ? "positive" : score < -THRESHOLD ? "negative" : "neutral";
  return { score, label };
}
