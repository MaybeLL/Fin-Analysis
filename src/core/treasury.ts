import { FinAnalysisError } from "../errors.js";
import { HttpError, requestText } from "./http.js";
import { toDay } from "./times.js";

const BASE = "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv";
const TENORS = {
  "3m": "3 Mo", "6m": "6 Mo", "1y": "1 Yr", "2y": "2 Yr",
  "5y": "5 Yr", "10y": "10 Yr", "20y": "20 Yr", "30y": "30 Yr",
};
const invalid = () => new FinAnalysisError("Invalid Treasury par yield curve CSV.", "PROVIDER_ERROR");

async function annualCurve(year: number) {
  const url = new URL(`${BASE}/${year}/all`);
  url.searchParams.set("type", "daily_treasury_yield_curve");
  url.searchParams.set("field_tdr_date_value", String(year));
  url.searchParams.set("_format", "csv");
  const csv = await requestText("U.S. Treasury", url);
  // Only numeric data and fixed tenor names; the Treasury quotes column names with spaces.
  const [header, ...rows] = csv.trim().split(/\r?\n/);
  const columns = header.split(",").map((s) => s.trim().replace(/^"([^"]*)"$/, "$1"));
  const indices = Object.entries(TENORS).map(([key, name]) => [key, columns.indexOf(name)] as const);
  if (columns[0] !== "Date" || !["2 Yr", "10 Yr", "3 Mo"].every((name) => columns.includes(name))) throw invalid();
  const seen = new Set<string>();
  return rows.map((line) => {
    const cells = line.split(",");
    const match = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(cells[0]);
    if (!match || Number(match[3]) !== year || cells.length !== columns.length) throw invalid();
    const date = `${match[3]}-${match[1]}-${match[2]}`;
    if (!Number.isFinite(Date.parse(date)) || toDay(new Date(date)) !== date || seen.has(date)) throw invalid();
    seen.add(date);
    const yields: Record<string, number | null> = {};
    for (const [key, i] of indices) {
      const raw = cells[i]?.trim();
      if (!raw || raw === "N/A") yields[key] = null;
      else if (/^-?\d+(\.\d+)?$/.test(raw) && Number.isFinite(Number(raw))) yields[key] = Number(raw);
      else throw invalid();
    }
    if (Object.values(yields).every((rate) => rate === null)) throw invalid();
    return { date, yields_percent: yields };
  });
}

export async function fetchTreasury() {
  const today = new Date();
  const year = today.getUTCFullYear();
  const records = await annualCurve(year).catch((error: unknown) => {
    // The new annual CSV may not exist until the first trading day.
    if (today.getUTCMonth() === 0 && today.getUTCDate() <= 7 && error instanceof HttpError && error.status === 404) {
      return [];
    }
    throw error;
  });
  const warnings = records.length ? [] : [`No ${year} Treasury rows available. Showing the previous year.`];
  const combined = records.length < 24 ? [...records, ...await annualCurve(year - 1)] : records;
  if (!combined.length) throw new FinAnalysisError("No Treasury yield observations.", "NO_DATA");
  return { records: combined.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 24), warnings };
}
