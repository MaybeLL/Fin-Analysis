/**
 * Decide whether an article actually mentions a company.
 *
 * Providers tag loosely related stories with a ticker, so a story about Nike can show
 * up under AAPL. Matching is by name and ticker, and is case-aware so that "apple" the
 * fruit or a travel "visa" does not count.
 */

export type Mention = "title" | "summary" | null;

/** Names the press uses that cannot be derived from the legal name. */
const KNOWN_ALIASES: Record<string, string[]> = {
  AMZN: ["Amazon", "AWS"],
  "BRK.A": ["Berkshire", "Buffett"],
  "BRK.B": ["Berkshire", "Buffett"],
  GOOG: ["Google"],
  GOOGL: ["Google"],
  JPM: ["JPMorgan", "JP Morgan"],
  KO: ["Coke"],
  META: ["Facebook", "Instagram", "WhatsApp"],
  TSM: ["TSMC", "Taiwan Semi"],
};
const LEGAL_SUFFIX =
  /[\s,]+(?:inc|incorporated|corp|corporation|company|co|ltd|limited|llc|plc|sa|nv|ag|se|lp|holdings?|group|class [a-c]|&)\.?$/i;
/** Dropped only when a single distinctive word remains ("Ford Motor", "Meta Platforms"). */
const DESCRIPTOR = /^(\S+)\s+(?:motors?|platforms?|manufacturing|technologies|technology|\.?com)$/i;
const TOO_GENERIC = new Set([
  "general", "american", "united", "national", "first", "international", "applied", "advanced",
]);
/** Shorter tickers are also ordinary words or letters, so they need explicit notation. */
const MIN_BARE_TICKER = 3;

// JavaScript's \b and \w only know ASCII, so word edges are spelled out.
const NOT_AFTER_WORD = String.raw`(?<![\p{L}\p{N}_])`;
const NOT_BEFORE_WORD = String.raw`(?![\p{L}\p{N}_])`;

/** Names to look for, not including the ticker itself. */
export function companyTerms(symbol: string, name: string | null, extra: string[] = []): string[] {
  const terms = [...(KNOWN_ALIASES[symbol] ?? []), ...extra];
  if (name) {
    let short = name.trim().replace(/^the\s+/i, "");
    for (let next = short.replace(LEGAL_SUFFIX, ""); next !== short; next = short.replace(LEGAL_SUFFIX, "")) {
      short = next;
    }
    terms.push(short);
    const distinctive = DESCRIPTOR.exec(short)?.[1];
    if (distinctive && !TOO_GENERIC.has(distinctive.toLowerCase())) terms.push(distinctive);
  }
  return [...new Set(terms.filter(Boolean))];
}

const escapeRegExp = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

function tickerPattern(symbol: string): string {
  const ticker = escapeRegExp(symbol);
  const notation = [
    String.raw`\$${ticker}${NOT_BEFORE_WORD}`,
    String.raw`\((?:[A-Za-z]+:\s*)?${ticker}\)`,
    String.raw`${NOT_AFTER_WORD}(?:NYSE|NASDAQ|Nasdaq):\s*${ticker}${NOT_BEFORE_WORD}`,
  ];
  if (symbol.length >= MIN_BARE_TICKER) notation.push(NOT_AFTER_WORD + ticker + NOT_BEFORE_WORD);
  return notation.join("|");
}

/** Return a function giving where an article mentions the company. */
export function buildMatcher(symbol: string, name: string | null, extra: string[] = []) {
  const spellings = new Set(companyTerms(symbol, name, extra).flatMap((term) => [term, term.toUpperCase()]));
  const names = [...spellings].map(
    // Hyphens also match a space: "Coca-Cola" is often written "Coca Cola".
    (term) => NOT_AFTER_WORD + escapeRegExp(term).replaceAll("-", "[\\- ]") + NOT_BEFORE_WORD,
  );
  const pattern = new RegExp([tickerPattern(symbol), ...names].join("|"), "u");
  return (title: string, summary: string): Mention =>
    pattern.test(title) ? "title" : pattern.test(summary) ? "summary" : null;
}
