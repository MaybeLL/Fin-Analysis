import { FinAnalysisError } from "../errors.js";
import { isObject } from "../json.js";
import { postPublicJson } from "./http.js";

const ENDPOINT = "https://api.bls.gov/publicAPI/v1/timeseries/data/";
export const SERIES = {
  cpi: { headline: "CUUR0000SA0", headline_sa: "CUSR0000SA0", core: "CUUR0000SA0L1E", core_sa: "CUSR0000SA0L1E" },
  payrolls: { total_nonfarm_sa: "CES0000000001" },
  unemployment: { unemployment_rate_sa: "LNS14000000" },
};
export type Indicator = keyof typeof SERIES;
export type Monthly = Record<string, { value: number | null; preliminary: boolean }>;

const invalid = () => new FinAnalysisError("BLS returned incomplete or malformed series.", "PROVIDER_ERROR");

export async function fetchBls(indicator: Indicator) {
  const year = new Date().getUTCFullYear();
  const ids = Object.values(SERIES[indicator]);
  // 24 displayed months plus the year needed for comparisons, even in January.
  const response = await postPublicJson("BLS", ENDPOINT, {
    seriesid: ids, startyear: String(year - 4), endyear: String(year),
  });
  if (!isObject(response)) throw invalid();
  if (/throttl|quota|limit|exceeded|too many/i.test(String(response.message ?? ""))) {
    throw new FinAnalysisError("BLS request limit reached.", "RATE_LIMITED");
  }
  if (response.status !== "REQUEST_SUCCEEDED") {
    throw new FinAnalysisError("BLS rejected the data request.", "PROVIDER_ERROR");
  }
  const series = response.Results?.series;
  if (!Array.isArray(series) || series.length !== ids.length) throw invalid();
  const records: Record<string, Monthly> = {};
  for (const id of ids) {
    const data = series.find((s) => s?.seriesID === id)?.data;
    if (!Array.isArray(data)) throw invalid();
    const monthly: Monthly = {};
    for (const point of data) {
      if (point?.period === "M13") continue; // annual average
      if (!isObject(point) || typeof point.period !== "string"
        || !/^\d{4}$/.test(point.year) || !/^M(0[1-9]|1[0-2])$/.test(point.period)) throw invalid();
      const month = `${point.year}-${point.period.slice(1)}`;
      if (monthly[month]) throw invalid();
      if (typeof point.value !== "string" && typeof point.value !== "number") throw invalid();
      const value = point.value === "-" ? null : Number(point.value);
      if (value !== null && (!/^\d+(\.\d+)?$/.test(String(point.value)) || !Number.isFinite(value)
        || (indicator === "cpi" && value <= 0) || (indicator === "unemployment" && value > 100))) throw invalid();
      const preliminary = Array.isArray(point.footnotes) && point.footnotes.some((f) => f?.code === "P");
      monthly[month] = { value, preliminary };
    }
    if (!Object.keys(monthly).length) {
      throw new FinAnalysisError(`No monthly BLS observations for ${id}.`, "NO_DATA");
    }
    records[id] = monthly;
  }
  return { records };
}
