import { fetchCached } from "./caching.js";
import type { Context } from "./context.js";
import { parseOwnership } from "./core/ownership.js";
import { fetchOwnership } from "./core/sec.js";
import { checkRange } from "./core/validation.js";
import { recentFilings, FILINGS_MAX_AGE, SEC } from "./filings.js";

export async function getInsiders(context: Context, symbol: string, limit = 5, age = FILINGS_MAX_AGE) {
  checkRange("limit", limit, 1, 20);
  const { filings, ...issuer } = await recentFilings(context, symbol, age);
  const matches = filings.filter((f) => f.form === "4" || f.form === "4/A").slice(0, limit);
  const documents = [];
  const warnings = [];
  // A filing is identified by accession; amendments get their own accession.
  for (const filing of matches) {
    const { payload, source } = await fetchCached(context, "sec_form4_" + filing.accession, issuer.cik,
      age === 0 ? 0 : 30 * 1440, async () => {
        const { url, xml } = await fetchOwnership(issuer.cik, filing);
        return { xml_url: url, ...parseOwnership(xml, issuer.cik, filing.form) };
      }, null);
    if (source.status === "stale") warnings.push(`Using stale XML for ${filing.accession}.`);
    documents.push({ ...filing, ...payload, source: { provider: SEC, ...source } });
  }
  if (!documents.length) warnings.push("No Form 4 or 4/A in the SEC recent submissions window.");
  return { ...issuer, as_of: documents[0]?.filed ?? null, filings: documents, warnings };
}
