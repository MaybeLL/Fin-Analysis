import { fetchCached, MAX_AGE_LIMIT } from "./caching.js";
import type { Context } from "./context.js";
import { fetchBls, SERIES, type Indicator, type Monthly } from "./core/bls.js";
import { fetchTreasury } from "./core/treasury.js";
import { checkRange, round } from "./core/validation.js";
import { FinAnalysisError } from "./errors.js";
import type { Json } from "./json.js";

export const MACRO_MAX_AGE = 360;

export async function getMacro(context: Context, name: string, limit = 6, maxAgeMinutes = MACRO_MAX_AGE) {
  checkRange("limit", limit, 1, 24);
  checkRange("max-age", maxAgeMinutes, 0, MAX_AGE_LIMIT);
  if (name === "treasury") {
    const { payload, source } = await fetchCached(context, "macro_treasury", "US", maxAgeMinutes, fetchTreasury, null);
    const warnings: string[] = [...(payload.warnings ?? [])];
    const observations = payload.records.slice(0, limit).map(({ date, yields_percent }: Json) => {
      const spread = (short: string) => yields_percent["10y"] === null || yields_percent[short] === null
        ? null : round((yields_percent["10y"] - yields_percent[short]) * 100, 0);
      if (Object.values(yields_percent).includes(null)) warnings.push(`Some Treasury yields unavailable on ${date}.`);
      return { date, yields_percent, spread_10y_2y_bps: spread("2y"), spread_10y_3m_bps: spread("3m") };
    });
    return {
      indicator: name, as_of: observations[0].date, observations, warnings,
      source: { provider: "U.S. Treasury", ...source },
    };
  }
  if (!Object.hasOwn(SERIES, name)) {
    throw new FinAnalysisError("Expected treasury, cpi, unemployment or payrolls.", "BAD_INPUT");
  }
  const indicator = name as Indicator;
  const { payload, source } = await fetchCached(
    context, `macro_${indicator}`, "US", maxAgeMinutes, () => fetchBls(indicator), null,
  );
  const { observations, warnings } = monthlyObservations(indicator, payload.records, limit);
  return {
    indicator, as_of: observations[0].month, observations, warnings,
    source: { provider: "BLS", series: SERIES[indicator], ...source },
  };
}

function monthlyObservations(indicator: Indicator, data: Record<string, Monthly>, limit: number) {
  const warnings = new Set<string>();
  const months = new Set(Object.values(data).flatMap((series) => Object.keys(series)));
  const observations = [...months].sort().reverse().slice(0, limit).map((month) => {
    const [year, m] = month.split("-").map(Number);
    const prior = m === 1 ? `${year - 1}-12` : `${year}-${String(m - 1).padStart(2, "0")}`;
    const annual = `${year - 1}-${month.slice(5)}`;
    const read = (id: string, period: string) => {
      const value = data[id][period]?.value ?? null;
      if (value === null) warnings.add(`BLS ${id} unavailable for ${period}; dependent values are null.`);
      return value;
    };
    const preliminary = Object.values(data).some((series) => series[month]?.preliminary);
    if (indicator === "cpi") {
      const percent = (id: string, period: string) => {
        const current = read(id, month);
        const before = read(id, period);
        return current === null || !before ? null : round((current / before - 1) * 100, 2);
      };
      const { headline, headline_sa, core, core_sa } = SERIES.cpi;
      return {
        month, preliminary, index_nsa: read(headline, month), core_index_nsa: read(core, month),
        yoy_percent: percent(headline, annual), mom_percent: percent(headline_sa, prior),
        core_yoy_percent: percent(core, annual), core_mom_percent: percent(core_sa, prior),
      };
    }
    const id = indicator === "payrolls" ? SERIES.payrolls.total_nonfarm_sa : SERIES.unemployment.unemployment_rate_sa;
    const current = read(id, month);
    const before = read(id, prior);
    const difference = current === null || before === null ? null : current - before;
    if (indicator === "unemployment") {
      return { month, preliminary, rate_percent: current, change_pp: difference === null ? null : round(difference, 2) };
    }
    return {
      month, preliminary, jobs: current === null ? null : Math.round(current * 1000),
      change_jobs: difference === null ? null : Math.round(difference * 1000),
    };
  });
  return { observations, warnings: [...warnings] };
}
