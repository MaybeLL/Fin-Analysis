import { fetchCached, MAX_AGE_LIMIT } from "./caching.js";
import type { Context } from "./context.js";
import { fetchCompanyFacts, secError, validDate, type Filing } from "./core/sec.js";
import { checkRange, normalizeSymbol } from "./core/validation.js";
import { FinAnalysisError } from "./errors.js";
import { FILINGS_MAX_AGE, recentFilings, SEC } from "./filings.js";
import { isObject, type Json } from "./json.js";

export const STATEMENTS_MAX_AGE = 360;

// Aliases are ordered. Never add separate product/service or segment facts together.
const FIELDS = {
  income_statement: {
    revenue: ["Revenues", "Revenue", "RevenueFromContractWithCustomerExcludingAssessedTax", "SalesRevenueNet"],
    gross_profit: ["GrossProfit"],
    operating_income: ["OperatingIncomeLoss", "ProfitLossFromOperatingActivities"],
    net_income: ["NetIncomeLoss", "ProfitLoss"],
    research_and_development: ["ResearchAndDevelopmentExpense"],
  },
  balance_sheet: {
    cash_and_equivalents: ["CashAndCashEquivalentsAtCarryingValue", "CashAndCashEquivalents"],
    assets: ["Assets"],
    liabilities: ["Liabilities"],
    equity: ["StockholdersEquity", "Equity"],
  },
  cash_flow: {
    operating: ["NetCashProvidedByUsedInOperatingActivities", "CashFlowsFromUsedInOperatingActivities"],
    investing: ["NetCashProvidedByUsedInInvestingActivities", "CashFlowsFromUsedInInvestingActivities"],
    financing: ["NetCashProvidedByUsedInFinancingActivities", "CashFlowsFromUsedInFinancingActivities"],
    capex: ["PaymentsToAcquirePropertyPlantAndEquipment", "PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities"],
    share_repurchases: ["PaymentsForRepurchaseOfCommonStock"],
    dividends_paid: ["PaymentsOfDividends", "PaymentsOfDividendsCommonStock"],
  },
};
const concepts = new Set(Object.values(FIELDS).flatMap((section) => Object.values(section).flat()));

interface Fact {
  tag: string;
  taxonomy: string;
  currency: string;
  start?: string;
  value: number;
}
interface Report extends Filing {
  report_date: string;
  facts: Fact[];
  amended: boolean;
}

async function loadReports(context: Context, symbol: string, age: number) {
  const issuer = await recentFilings(context, symbol, Math.min(age, FILINGS_MAX_AGE));
  if (issuer.source.status === "stale") throw new FinAnalysisError(issuer.source.message!, issuer.source.code!);
  const { company, cik, sic, filings } = issuer;
  const facts = await fetchCompanyFacts(cik);
  const reports = new Map<string, Report>();
  const amendments = new Set(filings.filter((f) => f.form.endsWith("/A")).map((f) => f.form.slice(0, -2) + f.report_date));
  for (const f of filings) {
    if (!f.report_date || !["10-Q", "10-K", "20-F", "40-F"].includes(f.form)) continue;
    reports.set(f.accession, {
      ...f, report_date: f.report_date, facts: [], amended: amendments.has(f.form + f.report_date),
    });
  }
  // Match both the accession and report date. Each filing also contains comparative prior periods.
  for (const taxonomy of ["us-gaap", "ifrs-full"]) {
    const tags = facts[taxonomy];
    if (tags === undefined) continue;
    if (!isObject(tags)) throw secError("Malformed XBRL taxonomy.");
    for (const tag of concepts) {
      if (!tags[tag]) continue;
      if (!isObject(tags[tag].units)) throw secError("Malformed XBRL units.");
      for (const [currency, values] of Object.entries(tags[tag].units)) {
        if (!/^[A-Z]{3}$/.test(currency)) continue;
        if (!Array.isArray(values)) throw secError("Malformed XBRL values.");
        for (const point of values) {
          if (!isObject(point) || typeof point.accn !== "string") throw secError("Invalid XBRL fact.");
          const report = reports.get(point.accn);
          if (!report) continue;
          if (!validDate(point.end)) throw secError("Invalid XBRL end date.");
          if (point.end !== report.report_date) continue;
          if (!Number.isFinite(point.val) || (point.start !== undefined && !validDate(point.start))) {
            throw secError("Invalid XBRL amount or period.");
          }
          report.facts.push({ tag, taxonomy, currency, start: point.start, value: point.val });
        }
      }
    }
  }
  const available = [...reports.values()].filter((r) => r.facts.length)
    .sort((a, b) => b.report_date.localeCompare(a.report_date));
  if (!available.length) throw new FinAnalysisError(`No supported recent SEC financial statements for ${symbol}.`, "NO_DATA");
  const missing = [...reports.values()].filter((r) => !r.facts.length)
    .map(({ form, report_date, filed, url }) => ({ form, report_date, filed, url }));
  return { company, cik, sic, reports: available, missing, older_files: issuer.older_files };
}

const days = (start: string, end: string) => (Date.parse(end) - Date.parse(start)) / 86400000;
const quarter = (length: number) => length >= 75 && length <= 105;

function statement(report: Report, prior: Report | undefined, quarterly: boolean, bank: boolean, requested?: string) {
  const available = [...new Set(report.facts.map((fact) => fact.currency))].sort();
  const currency = requested ? (available.includes(requested) ? requested : null) : available.length === 1 ? available[0] : null;
  const warnings = new Set<string>();
  const derived: string[] = [];
  const sourceTags: Record<string, string> = {};
  const missing: string[] = [];
  if (!currency) warnings.add(`Specify a reported currency with --currency (${available.join(", ")}). No FX conversion.`);
  if (bank) warnings.add("Revenue and gross profit withheld for lending institutions.");
  if (report.amended) warnings.add("An amendment exists. Values refer to the original filing.");
  const end = report.report_date;

  function amount(field: string, tags: string[], instant: boolean): number | null {
    if (!currency || (bank && (field === "revenue" || field === "gross_profit"))) return null;
    for (const tag of tags) {
      const matches = report.facts.filter((f) => f.currency === currency && f.tag === tag);
      const direct = matches.filter((f) => {
        if (instant) return !f.start;
        if (!f.start) return false;
        const length = days(f.start, end);
        return quarterly ? quarter(length) : length >= 350 && length <= 380;
      });
      if (direct.length) {
        if (direct.every((f) => f.value === direct[0].value && f.start === direct[0].start && f.taxonomy === direct[0].taxonomy)) {
          sourceTags[field] = `${direct[0].taxonomy}:${tag}`;
          return direct[0].value;
        }
        warnings.add(`Conflicting ${field} values withheld.`);
        return null;
      }
      // Only subtract additive flows. Require identical fiscal starts, tags and units.
      if (instant || !quarterly || !prior || prior.form !== "10-Q" || report.amended || prior.amended
        || !quarter(days(prior.report_date, end))) continue;
      const totals = matches.filter((f) => f.start && days(f.start, end) >= 150 && days(f.start, end) <= 380);
      if (totals.length !== 1) continue;
      const total = totals[0];
      const before = prior.facts.filter((f) => f.currency === currency && f.tag === tag
        && f.taxonomy === total.taxonomy && f.start === total.start);
      if (before.length === 1) {
        sourceTags[field] = `${total.taxonomy}:${tag}`;
        derived.push(field);
        return total.value - before[0].value;
      }
    }
    missing.push(field);
    return null;
  }

  const sections: Json = {};
  for (const [section, fields] of Object.entries(FIELDS)) {
    sections[section] = Object.fromEntries(Object.entries(fields).map(([field, tags]) =>
      [field, amount(field, tags, section === "balance_sheet")]));
  }
  if (missing.length) warnings.add(`Missing or incomparable fields: ${missing.join(", ")}.`);
  return {
    period_end: end, filed: report.filed, form: report.form, accession: report.accession, url: report.url,
    currency, available_currencies: available, ...sections, source_tags: sourceTags, derived_fields: derived,
    prior_accession: derived.length ? prior!.accession : null, warnings: [...warnings],
  };
}

export async function getStatements(
  context: Context, rawSymbol: string, period = "annual", limit = 4, age = STATEMENTS_MAX_AGE, currency?: string,
) {
  const symbol = normalizeSymbol(rawSymbol);
  checkRange("limit", limit, 1, 8);
  checkRange("max-age", age, 0, MAX_AGE_LIMIT);
  if (period !== "annual" && period !== "quarterly") throw new FinAnalysisError("Use annual or quarterly.", "BAD_INPUT");
  if (currency !== undefined && !/^[a-z]{3}$/i.test(currency)) {
    throw new FinAnalysisError("Use a three-letter currency.", "BAD_INPUT");
  }
  const { payload, source } = await fetchCached(context, "sec_statements", symbol, age,
    () => loadReports(context, symbol, age), null);
  const reports: Report[] = payload.reports;
  const quarterly = period === "quarterly";
  const bank = /^(60|61)\d\d$/.test(payload.sic);
  const statements = reports.flatMap((report, i) => {
    const prior = reports[i + 1];
    const fourth = report.form === "10-K" && prior?.form === "10-Q" && quarter(days(prior.report_date, report.report_date));
    if (quarterly ? report.form !== "10-Q" && !fourth : report.form === "10-Q") return [];
    return [statement(report, prior, quarterly, bank, currency?.toUpperCase())];
  }).slice(0, limit);
  if (!statements.length) throw new FinAnalysisError(`No supported recent ${period} disclosures for ${symbol}.`, "NO_DATA");
  const warnings = [];
  const unavailable = payload.missing.filter((f: Filing) =>
    (quarterly ? f.form === "10-Q" || f.form === "10-K" : f.form !== "10-Q") &&
    f.report_date! >= statements.at(-1)!.period_end);
  if (payload.older_files && statements.length < limit) {
    warnings.push("Fewer periods matched than requested. Older SEC submission archives were not searched.");
  }
  if (unavailable.length) warnings.push("Some filings have no matching XBRL fields. See unavailable_reports.");
  if (statements.some((r) => r.warnings.length)) warnings.push("Read warnings on individual statements.");
  return {
    symbol, company: payload.company, cik: payload.cik, period, as_of: statements[0].period_end,
    statements, unavailable_reports: unavailable, older_files: payload.older_files, warnings, source: { provider: SEC, ...source },
  };
}
