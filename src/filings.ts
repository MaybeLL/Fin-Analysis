import { fetchCached, MAX_AGE_LIMIT } from "./caching.js";
import type { Context } from "./context.js";
import { fetchSubmissions, fetchTickers, type Filing } from "./core/sec.js";
import { checkRange, normalizeSymbol } from "./core/validation.js";
import { FinAnalysisError } from "./errors.js";

export const FILINGS_MAX_AGE = 60;
export const SEC = "SEC EDGAR";

export async function recentFilings(context: Context, rawSymbol: string, age: number) {
  const symbol = normalizeSymbol(rawSymbol);
  checkRange("max-age", age, 0, MAX_AGE_LIMIT);
  const { payload, source } = await fetchCached(context, "sec_filings", symbol, age, async () => {
    const directory = await fetchCached(context, "sec_tickers", "US", age === 0 ? 0 : 1440, fetchTickers, null);
    if (directory.source.status === "stale") {
      throw new FinAnalysisError(directory.source.message!, directory.source.code!);
    }
    const cik = directory.payload.tickers[symbol.replaceAll(".", "-")];
    if (cik === "") throw new FinAnalysisError(`Ambiguous SEC ticker: ${symbol}.`, "PROVIDER_ERROR");
    if (!cik) throw new FinAnalysisError(`No SEC ticker mapping for ${symbol}.`, "NO_DATA");
    return fetchSubmissions(cik);
  }, null);
  return {
    symbol, company: payload.company as string, cik: payload.cik as string, sic: payload.sic as string,
    filings: payload.filings as Filing[], older_files: Boolean(payload.older_files),
    source: { provider: SEC, ...source },
  };
}

export async function getFilings(
  context: Context, symbol: string, form?: string, limit = 10, age = FILINGS_MAX_AGE,
) {
  checkRange("limit", limit, 1, 100);
  const forms = form?.split(",").map((f) => f.trim().toUpperCase());
  if (forms?.some((f) => !/^[A-Z0-9][A-Z0-9 /.-]{0,29}$/.test(f))) {
    throw new FinAnalysisError("Use comma-separated SEC form names, e.g. 10-K,10-Q,8-K.", "BAD_INPUT");
  }
  const { filings, ...issuer } = await recentFilings(context, symbol, age);
  const matches = filings.filter((f) => !forms || forms.includes(f.form.toUpperCase())).slice(0, limit);
  return {
    ...issuer, as_of: matches[0]?.filed ?? null, filings: matches,
    warnings: matches.length ? [] : ["No matching forms in the SEC recent submissions window."],
  };
}
