import assert from "node:assert/strict";
import { test } from "node:test";

import { classify } from "../src/core/lexicon.js";
import { buildMatcher, companyTerms } from "../src/core/relevance.js";
import { cleanText } from "../src/core/text.js";

test("sentiment labels", () => {
  const cases: Record<string, string> = {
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
    "Results didn’t miss expectations": "positive",
    "Apple to report earnings on Thursday": "neutral",
    "Analysts set a price target ahead of earnings": "neutral",
    "Top analysts discuss the company": "neutral",
    "": "neutral",
  };
  for (const [text, expected] of Object.entries(cases)) {
    const { score, label } = classify(text);
    assert.equal(label, expected, `${text} (${score})`);
    assert.ok(Math.abs(score) < 1);
  }
});

test("company terms drop legal suffixes", () => {
  const cases: [string, string, string][] = [
    ["AAPL", "Apple Inc.", "Apple"],
    ["KO", "The Coca-Cola Company", "Coca-Cola"],
    ["F", "Ford Motor Co", "Ford"],
    ["MMM", "3M Company", "3M"],
    ["T", "AT&T Inc.", "AT&T"],
    ["GM", "General Motors Company", "General Motors"],
    ["GOOGL", "Alphabet Inc.", "Google"],
    ["TSM", "Taiwan Semiconductor Manufacturing Company Limited", "TSMC"],
  ];
  for (const [symbol, name, expected] of cases) {
    assert.ok(companyTerms(symbol, name).includes(expected), `${symbol}: ${companyTerms(symbol, name)}`);
  }
  assert.ok(!companyTerms("GM", "General Motors Company").includes("General"));
});

test("where the company is mentioned", () => {
  const apple = buildMatcher("AAPL", "Apple Inc.");
  assert.equal(apple("Apple's new phone", ""), "title");
  assert.equal(apple("Tech rallies", "Led by AAPL."), "summary");
  assert.equal(apple("Nike expects no growth", "Sales shrink."), null);
  assert.equal(apple("Pineapple and apple prices rise", ""), null);
  assert.equal(buildMatcher("NVDA", "Nvidia Corp")("NVIDIA ships chips", ""), "title");
  assert.equal(buildMatcher("KO", "The Coca-Cola Company")("Coca Cola raises outlook", ""), "title");
  assert.equal(buildMatcher("AAPL", "Apple Inc.", ["iPhone"])("iPhone sales jump", ""), "title");
  assert.equal(buildMatcher("BRK-B", null)("Buy BRK-B now", ""), "title");
});

test("short tickers need ticker notation", () => {
  assert.equal(buildMatcher("V", "Visa Inc.")("New visa rules; Plan V fails", ""), null);
  const att = buildMatcher("T", "AT&T Inc.");
  assert.equal(att("Model T turns 100", ""), null);
  for (const title of ["Buy (T) now", "Why $T fell", "Telecom (NYSE: T) dips"]) assert.equal(att(title, ""), "title");
});

test("aliases with special characters are matched literally", () => {
  assert.equal(buildMatcher("AAPL", null, ["C++ (x)", "a/b"])("Uses C++ (x) here", ""), "title");
});

test("HTML entities are decoded", () => {
  assert.equal(cleanText(" AT&amp;T&#39;s &#x201C;plan&#148; &ndash; &unknown; "), "AT&T's “plan” – &unknown;");
  assert.equal(cleanText("&amp;lt;"), "&lt;"); // decoded once, not twice
  assert.equal(cleanText(null), "");
});
