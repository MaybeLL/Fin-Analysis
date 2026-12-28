import { FinAnalysisError } from "../errors.js";
import { isObject } from "../json.js";
import { HttpError, postPublicJson } from "./http.js";
import { daysAgo, toDay } from "./times.js";

const ENDPOINT = "https://api.finra.org/data/group/otcMarket/name/consolidatedShortInterest";

export async function fetchShortInterest(symbol: string) {
  // FINRA identifies Berkshire B as BRKB. Do not strip punctuation for arbitrary issuers.
  const code = symbol === "BRK.B" || symbol === "BRK-B" ? "BRKB" : symbol;
  const rows = await postPublicJson("FINRA", ENDPOINT, {
    compareFilters: [
      { fieldName: "symbolCode", compareType: "EQUAL", fieldValue: code },
      { fieldName: "settlementDate", compareType: "GREATER_THAN", fieldValue: toDay(daysAgo(400)) },
    ],
    limit: 100, // two settlements per month; enough for the entire window without paging
  }).catch((error: unknown) => {
    if (error instanceof HttpError && error.status === 204) return [];
    throw error;
  });
  if (!Array.isArray(rows) || rows.length >= 100) throw invalid();
  if (!rows.length) throw new FinAnalysisError(`No recent FINRA short interest for ${symbol}.`, "NO_DATA");
  const dates = new Set<string>();
  const records = rows.map((row) => {
    if (!isObject(row) || row.symbolCode !== code || !Number.isSafeInteger(row.currentShortPositionQuantity)
      || row.currentShortPositionQuantity < 0) throw invalid();
    const date = row.settlementDate;
    if (typeof date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date))
      || toDay(new Date(date)) !== date || dates.has(date)) throw invalid();
    dates.add(date);
    return row;
  });
  return { provider_symbol: code, records: records.sort((a, b) => b.settlementDate.localeCompare(a.settlementDate)) };
}

const invalid = () => new FinAnalysisError("Invalid or ambiguous FINRA short interest records.", "PROVIDER_ERROR");
