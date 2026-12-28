import { setTimeout as delay } from "node:timers/promises";
import { FinAnalysisError } from "../errors.js";
import { isObject, type Json } from "../json.js";
import { HttpError, requestText } from "./http.js";
import { toDay } from "./times.js";

const DATA = "https://data.sec.gov";
const WWW = "https://www.sec.gov";
const ACCESSION = /^\d{10}-\d{2}-\d{6}$/;
export const secError = (detail: string) => new FinAnalysisError(`SEC EDGAR: ${detail}`, "PROVIDER_ERROR");
export const validDate = (date: unknown): date is string =>
  typeof date === "string" && /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date))
    && toDay(new Date(date)) === date;

let nextRequest = 0;

// SEC asks automated clients to identify themselves and stay below 10 requests/s.
// Reserve slots before awaiting so concurrent queries in this process share the limit.
async function read(url: string): Promise<string> {
  const identity = process.env.SEC_USER_AGENT?.trim();
  if (!identity || !/^[\x20-\x7e]+$/.test(identity) || !/^.+\s+[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identity)) {
    throw new FinAnalysisError("Set SEC_USER_AGENT to your name or organization followed by a contact email.", "BAD_CONFIG");
  }
  const now = Date.now();
  const slot = Math.max(now, nextRequest);
  nextRequest = slot + 150;
  if (slot > now) await delay(slot - now);
  try {
    return await requestText("SEC EDGAR", new URL(url), {
      headers: { "User-Agent": identity }, redirect: "error",
    });
  } catch (error) {
    if (error instanceof HttpError && error.status === 403) {
      throw secError("Access denied (HTTP 403). Check SEC_USER_AGENT and SEC fair access limits.");
    }
    throw error;
  }
}

async function json(url: string): Promise<Json> {
  const text = await read(url);
  try {
    const data = JSON.parse(text);
    if (isObject(data)) return data;
  } catch { /* Never echo the response body. */ }
  throw secError("Expected a JSON object.");
}

export async function fetchTickers() {
  const data = await json(`${WWW}/files/company_tickers.json`);
  const tickers: Record<string, string> = {};
  for (const entry of Object.values(data)) {
    if (!isObject(entry) || typeof entry.ticker !== "string" || !entry.ticker ||
      !/^\d{1,10}$/.test(String(entry.cik_str)) || !Number(entry.cik_str)) throw secError("Invalid ticker directory.");
    const code = entry.ticker.toUpperCase();
    const cik = String(entry.cik_str).padStart(10, "0");
    tickers[code] = tickers[code] === undefined || tickers[code] === cik ? cik : "";
  }
  if (!Object.keys(tickers).length) throw secError("Empty ticker directory.");
  return { tickers };
}

export interface Filing {
  accession: string;
  form: string;
  filed: string;
  report_date: string | null;
  description: string | null;
  url: string;
}

const archive = (cik: string, accession: string) =>
  `${WWW}/Archives/edgar/data/${Number(cik)}/${accession.replaceAll("-", "")}/`;

export async function fetchSubmissions(cik: string) {
  const data = await json(`${DATA}/submissions/CIK${cik}.json`);
  const recent = data.filings?.recent;
  if (Number(data.cik) !== Number(cik) || !isObject(recent) || typeof data.name !== "string" ||
    !Array.isArray(recent.form) || !["accessionNumber", "filingDate", "reportDate", "primaryDocument"].every(
      (key) => Array.isArray(recent[key]) && recent[key].length === recent.form.length,
    )) throw secError("Invalid submissions data.");
  const filings: Filing[] = recent.form.map((form: unknown, i: number) => {
    const accession = recent.accessionNumber[i];
    const filed = recent.filingDate[i];
    const report = recent.reportDate[i];
    const file = recent.primaryDocument[i];
    if (typeof form !== "string" || !form || typeof accession !== "string" || !ACCESSION.test(accession)
      || !validDate(filed) || (report && !validDate(report))) throw secError("Invalid filing metadata.");
    const safe = typeof file === "string" && /^(?:[\w-]+\/)?[\w-][\w.-]*$/.test(file);
    return {
      accession, form, filed, report_date: validDate(report) ? report : null,
      description: recent.primaryDocDescription?.[i] || null,
      url: archive(cik, accession) + (safe ? file : `${accession}-index.html`),
    };
  });
  return {
    cik, company: data.name, sic: data.sic, filings: filings.sort((a, b) => b.filed.localeCompare(a.filed)),
    older_files: Boolean(data.filings.files?.length),
  };
}

export async function fetchCompanyFacts(cik: string) {
  const data = await json(`${DATA}/api/xbrl/companyfacts/CIK${cik}.json`);
  if (Number(data.cik) !== Number(cik) || !isObject(data.facts) || !Object.keys(data.facts).length) {
    throw secError("Invalid company facts.");
  }
  return data.facts;
}

export async function fetchOwnership(cik: string, filing: Filing) {
  // The xslF345X... directory renders HTML. The raw XML sits beside that directory.
  const file = filing.url.split("/").at(-1)!;
  if (!/^[\w-][\w.-]*\.xml$/i.test(file)) throw secError("Missing ownership XML document.");
  const url = archive(cik, filing.accession) + file;
  return { url, xml: await read(url) };
}
