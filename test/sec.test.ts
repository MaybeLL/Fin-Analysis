import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { HTTP, useHarness } from "./support.js";
import { parseOwnership } from "../src/core/ownership.js";
import type { Json } from "../src/json.js";

const directory = "/files/company_tickers.json";
const cik = "0000320193";
const recent = `/submissions/CIK${cik}.json`;
const facts = `/api/xbrl/companyfacts/CIK${cik}.json`;
const archive = "/Archives/edgar/data/320193/";
const acc = (n: number) => `0000320193-26-${String(n).padStart(6, "0")}`;
const report = (n: number, form: string, date: string) => ({
  accessionNumber: acc(n), filingDate: date, reportDate: date, form,
  primaryDocument: form.startsWith("4") ? "xslF345X06/form4.xml" : "report.htm",
});
const q1 = report(1, "10-Q", "2026-03-31");
const q2 = report(2, "10-Q", "2026-06-30");
const q3 = report(3, "10-Q", "2026-09-30");
const annual = report(4, "10-K", "2026-12-31");
const form4 = report(5, "4", "2026-11-30");
const xmlPath = archive + acc(5).replaceAll("-", "") + "/form4.xml";
const submissions = (...rows: Json[]) => ({
  cik, name: "Company", sic: "3571",
  filings: { recent: Object.fromEntries(Object.keys(q1).map((k) => [k, rows.map((r) => r[k])])), files: [{}] },
});
const point = (filing: typeof q1, val: number, start: string | null = "2026-01-01") => ({
  accn: filing.accessionNumber, end: filing.reportDate, ...(start ? { start } : {}), val,
});
const usd = (...points: Json[]) => ({ units: { USD: points } });
const gaap = (tags: Json) => ({ cik: 320193, facts: { "us-gaap": tags } });

const xml = `<?xml version="1.0"?><ownershipDocument>
  <documentType>4</documentType><issuer><issuerCik>320193</issuerCik></issuer>
  <reportingOwner><reportingOwnerId><rptOwnerName>A &amp; B</rptOwnerName></reportingOwnerId>
    <reportingOwnerRelationship><officerTitle>CFO</officerTitle></reportingOwnerRelationship></reportingOwner>
  <aff10b5One>true</aff10b5One>
  <nonDerivativeTable><nonDerivativeTransaction>
    <securityTitle><value>Common</value><footnoteId id="F1"/></securityTitle>
    <transactionDate><value>2026-11-28</value></transactionDate>
    <transactionCoding><transactionCode>F</transactionCode></transactionCoding>
    <transactionAmounts>
      <transactionShares><value>123.5</value></transactionShares>
      <transactionAcquiredDisposedCode><value>D</value></transactionAcquiredDisposedCode>
    </transactionAmounts>
    <postTransactionAmounts><sharesOwnedFollowingTransaction><value>0</value></sharesOwnedFollowingTransaction></postTransactionAmounts>
  </nonDerivativeTransaction></nonDerivativeTable>
  <derivativeTable><derivativeTransaction>
    <transactionCoding><transactionCode>M</transactionCode></transactionCoding>
    <transactionDate><value>2026-11-29</value></transactionDate>
    <transactionAmounts><transactionPricePerShare><value>0</value></transactionPricePerShare></transactionAmounts>
  </derivativeTransaction></derivativeTable>
</ownershipDocument>`;

describe("SEC EDGAR", () => {
  const h = useHarness({}, { finnhub: "", alphaVantage: "" });
  function prepare(...forms: Json[]) {
    h.api[directory] = { 0: { ticker: "AAPL", cik_str: 320193 }, 1: { ticker: "BRK-B", cik_str: 320193 } };
    h.api[recent] = submissions(...forms);
  }

  test("rejects missing identity and invalid options before HTTP", async () => {
    for (const args of [["filings", "AAPL", "--form=,"], ["statements", "AAPL", "--period=month"],
      ["statements", "AAPL", "--currency=US"], ["insiders", "AAPL", "--limit=21"]]) {
      assert.equal((await h.cli(...args)).result.code, "BAD_INPUT");
    }
    for (const value of ["", "test@example.org", "name\r\nFake: test@example.org"]) {
      process.env.SEC_USER_AGENT = value;
      assert.equal((await h.cli("filings", "AAPL")).result.code, "BAD_CONFIG");
    }
    assert.deepEqual(h.calls, []);
  });

  test("normalizes tickers, filters after caching, and links the correct accession", async () => {
    prepare(q1, annual, q3, form4);
    const { result } = await h.cli("filings", "brk.b", "--form=10-q,10-k", "--limit=2");
    assert.equal(result.cik, cik);
    assert.deepEqual(result.filings.map((f: Json) => f.form), ["10-K", "10-Q"]);
    assert.equal(result.filings[0].url, "https://www.sec.gov" + archive + "000032019326000004/report.htm");
    assert.equal(result.older_files, true);
    const second = (await h.cli("filings", "BRK.B", "--form=4")).result;
    assert.equal(second.source.status, "cached");
    assert.equal(second.filings[0].form, "4");
    assert.deepEqual(h.calls, [directory, recent]);
    for (const r of h.requests) assert.equal(new Headers(r.init?.headers).get("user-agent"), process.env.SEC_USER_AGENT);
    assert.ok(!JSON.stringify(result).includes("test@example.org"));
  });

  test("unknown symbols, bad responses and SEC denials are different errors", async () => {
    prepare(q1);
    assert.equal((await h.cli("filings", "BAD")).result.code, "NO_DATA");
    for (const reply of [HTTP(403), HTTP(200, "<html>blocked</html>"), { ...submissions(q1), cik: 123 },
      { ...submissions(q1), filings: { recent: { form: [] } } }]) {
      h.api[recent] = reply;
      const failed = await h.cli("filings", "AAPL");
      assert.deepEqual([failed.code, failed.result.code], [1, "PROVIDER_ERROR"]);
      assert.ok(!JSON.stringify(failed).includes("test@example.org"));
    }
  });

  test("rate-limited directory refresh falls back to dated filings without claiming freshness", async () => {
    prepare(q1);
    await h.cli("filings", "AAPL");
    h.api[directory] = HTTP(429);
    const { result } = await h.cli("filings", "AAPL", "--max-age=0");
    assert.deepEqual([result.source.status, result.source.code, result.filings.length], ["stale", "RATE_LIMITED", 1]);
  });

  test("uses disclosed quarters, subtracts compatible accumulated flows, and keeps balance sheet levels", async () => {
    prepare(q1, q2, q3, annual);
    h.api[facts] = gaap({
      Revenues: usd(point(annual, 400), point(q3, 300), point(q3, 115, "2026-07-01"), point(q2, 182)),
      RevenueFromContractWithCustomerExcludingAssessedTax: usd(point(annual, 320)),
      Assets: usd(point(annual, 999, null), point(q3, 850, null)),
      NetCashProvidedByUsedInOperatingActivities: usd(point(annual, 98), point(q3, 75), point(q2, 40), point(q1, 10)),
      NetIncomeLoss: usd(point(annual, 2), point(q3, 1, "2026-01-04")),
    });
    const quarterly = (await h.cli("statements", "aapl", "--period=quarterly", "--limit=2")).result;
    const [fourth, third] = quarterly.statements;
    assert.equal(fourth.income_statement.revenue, 100);
    assert.equal(fourth.income_statement.net_income, null);
    assert.equal(fourth.cash_flow.operating, 23);
    assert.equal(fourth.balance_sheet.assets, 999);
    assert.equal(fourth.prior_accession, acc(3));
    assert.deepEqual(fourth.derived_fields, ["revenue", "operating"]);
    assert.equal(third.income_statement.revenue, 115);
    assert.equal(third.cash_flow.operating, 35);
    const yearly = (await h.cli("statements", "AAPL")).result;
    assert.equal(yearly.statements[0].income_statement.revenue, 400);
    assert.equal(yearly.statements[0].source_tags.revenue, "us-gaap:Revenues");
    assert.equal(yearly.statements[0].cash_flow.operating, 98);
    assert.equal(yearly.older_files, true);
    assert.match(yearly.warnings.join(" "), /archives/);
    assert.deepEqual(quarterly.warnings, ["Read warnings on individual statements."]);
    assert.equal(h.count(facts), 1);
  });

  test("bad facts do not overwrite a good statement or cause internal errors", async () => {
    prepare(annual);
    h.api[facts] = gaap({ Assets: usd(point(annual, 100, null)) });
    await h.cli("statements", "AAPL");
    h.api[facts] = gaap({ Assets: usd({ ...point(annual, 100, null), val: "invalid" }) });
    const { result } = await h.cli("statements", "AAPL", "--max-age=0");
    assert.equal(result.source.status, "stale");
    assert.equal(result.source.code, "PROVIDER_ERROR");
    assert.equal(result.statements[0].balance_sheet.assets, 100);
  });

  test("excludes comparative periods and does not subtract across changed tags", async () => {
    prepare(q2, q3);
    h.api[facts] = gaap({
      Revenues: usd(point(q2, 130), { ...point(q3, 20, "2025-07-01"), end: "2025-09-30" }),
      SalesRevenueNet: usd(point(q3, 210)),
      Assets: usd(point(q3, 900, null)),
    });
    const { result } = await h.cli("statements", "AAPL", "--period=quarterly");
    assert.equal(result.statements[0].income_statement.revenue, null);
    assert.deepEqual(result.statements[0].derived_fields, []);
  });

  test("never treats YTD as a quarter or a conflicting value as certain", async () => {
    prepare(q3);
    h.api[facts] = gaap({ Revenues: usd(point(q3, 100)), Assets: usd(point(q3, 30, null), point(q3, 31, null)) });
    const { result } = await h.cli("statements", "AAPL", "--period=quarterly");
    assert.equal(result.statements[0].income_statement.revenue, null);
    assert.equal(result.statements[0].balance_sheet.assets, null);
    assert.match(result.statements[0].warnings.join(" "), /Conflicting/);
  });

  test("withholds bank revenue, marks amended originals and reports newer untagged filings", async () => {
    prepare(annual, q3, report(7, "10-Q/A", q3.reportDate));
    h.api[recent] = { ...h.api[recent] as Json, sic: "6021" };
    h.api[facts] = gaap({ Revenues: usd(point(q3, 200, "2026-07-01")), Assets: usd(point(q3, 345, null)) });
    const { result } = await h.cli("statements", "AAPL", "--period=quarterly");
    assert.equal(result.statements[0].income_statement.revenue, null);
    assert.equal(result.statements[0].balance_sheet.assets, 345);
    assert.match(result.statements[0].warnings.join(" "), /amendment/);
    assert.equal(result.unavailable_reports[0].report_date, annual.reportDate);
  });

  test("dual-currency IFRS reports require explicit selection, with no conversion", async () => {
    const foreign = report(8, "20-F", annual.reportDate);
    prepare(foreign);
    h.api[facts] = { cik, facts: { "ifrs-full": { Revenue: { units: {
      TWD: [point(foreign, 310)], USD: [point(foreign, 10)],
    } } } } };
    const first = (await h.cli("statements", "AAPL")).result.statements[0];
    assert.equal(first.currency, null);
    assert.equal(first.income_statement.revenue, null);
    assert.deepEqual(first.available_currencies, ["TWD", "USD"]);
    const second = (await h.cli("statements", "AAPL", "--currency=twd")).result.statements[0];
    assert.equal(second.income_statement.revenue, 310);
    assert.equal((await h.cli("statements", "AAPL", "--period=quarterly")).result.code, "NO_DATA");
  });

  test("uses raw XML, preserves derivative and tax codes, zero, missing prices and plan flags", async () => {
    prepare(form4);
    h.api[xmlPath] = HTTP(200, xml);
    const { result } = await h.cli("insiders", "AAPL");
    const filing = result.filings[0];
    assert.deepEqual(filing.owners, [{ name: "A & B", title: "CFO" }]);
    assert.equal(filing.plan_10b5_1, true);
    const [tax, option] = filing.transactions;
    assert.equal(tax.type, "exercise_price_or_tax_withholding");
    assert.equal(tax.shares, 123.5);
    assert.equal(tax.shares_after, 0);
    assert.equal(tax.price_per_share, null);
    assert.equal(option.derivative, true);
    assert.equal(option.price_per_share, 0);
    assert.ok(filing.warnings.length);
    assert.equal((await h.cli("insiders", "AAPL")).result.filings[0].source.status, "cached");
    assert.equal(h.count(xmlPath), 1);
    h.api[xmlPath] = HTTP(429);
    const stale = (await h.cli("insiders", "AAPL", "--max-age=0")).result;
    assert.equal(stale.filings[0].source.status, "stale");
    assert.match(stale.warnings.join(" "), /stale/);
  });

  test("no Form 4 in the recent window is distinct from a failed download", async () => {
    prepare(annual);
    const empty = await h.cli("insiders", "AAPL");
    assert.deepEqual([empty.code, empty.result.filings, empty.result.older_files], [0, [], true]);
    assert.match(empty.result.warnings[0], /window/);
    prepare(form4);
    h.api[xmlPath] = HTTP(403);
    const failed = await h.cli("insiders", "AAPL", "--max-age=0");
    assert.deepEqual([failed.code, failed.result.code], [1, "PROVIDER_ERROR"]);
  });

  test("invalid XML and wrong issuers cannot become empty transaction lists", async () => {
    prepare(form4);
    for (const bad of [xml.slice(0, -10), "<html/>", xml.replace("320193", "123"), "<!DOCTYPE x>" + xml]) {
      h.api[xmlPath] = HTTP(200, bad);
      assert.equal((await h.cli("insiders", "AAPL")).result.code, "PROVIDER_ERROR");
    }
    const amended = parseOwnership(xml.replace(">4<", ">4/A<"), cik, "4/A");
    assert.match(amended.warnings.join(" "), /Amendment/);
  });
});
