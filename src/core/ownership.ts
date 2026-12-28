import { cleanText } from "./text.js";
import { secError, validDate } from "./sec.js";

const invalid = () => secError("Invalid Form 4 ownership XML.");
const labels: Record<string, string> = {
  P: "purchase", S: "sale", A: "grant_or_award", M: "exercise_or_conversion", F: "exercise_price_or_tax_withholding",
  G: "gift", C: "conversion", D: "disposition_to_issuer", J: "other",
};

interface Element {
  name: string;
  children: Element[];
  text: string;
}

// Restricted EDGAR ownership XML. Keep repeated owners/transactions separate, ignore attributes,
// and reject unsupported markup (including DTDs) rather than expanding external entities.
function parseXml(xml: string) {
  const root: Element = { name: "", children: [], text: "" };
  const stack = [root];
  const tokens = /<\?xml[^?]*\?>|<!--[\s\S]*?-->|<\/?([\w.-]+)(?:\s[^<>]*?)?\s*\/?>|[^<]+/gy;
  while (tokens.lastIndex < xml.length) {
    const token = tokens.exec(xml);
    if (!token) throw invalid();
    const [raw, name] = token;
    const current = stack.at(-1)!;
    if (!raw.startsWith("<")) current.text += raw;
    else if (raw.startsWith("</")) {
      if (current.name !== name) throw invalid();
      stack.pop();
    } else if (name) {
      const element: Element = { name, children: [], text: "" };
      current.children.push(element);
      if (!raw.endsWith("/>")) stack.push(element);
    }
  }
  if (stack.length !== 1 || root.text.trim() || root.children.length !== 1 ||
    root.children[0].name !== "ownershipDocument") throw invalid();
  return root.children[0];
}

const children = (node: Element, key: string) => node.children.filter((child) => child.name === key);
function text(node: Element, ...path: string[]): string | null {
  for (const key of path) {
    const next = children(node, key);
    if (!next.length) return null;
    if (next.length > 1) throw invalid();
    node = next[0];
  }
  return cleanText(node.text) || null;
}

function numeric(raw: string | null) {
  if (raw === null) return null;
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(raw) || !Number.isFinite(Number(raw))) throw invalid();
  return Number(raw);
}

export function parseOwnership(xml: string, cik: string, form: string) {
  const root = parseXml(xml);
  if (Number(text(root, "issuer", "issuerCik")) !== Number(cik) || text(root, "documentType") !== form) throw invalid();
  const owners = children(root, "reportingOwner").map((owner) => {
    const name = text(owner, "reportingOwnerId", "rptOwnerName");
    if (!name) throw invalid();
    return { name, title: text(owner, "reportingOwnerRelationship", "officerTitle") };
  });
  if (!owners.length) throw invalid();
  const transactions = [];
  const warnings = new Set<string>();
  for (const kind of ["nonDerivative", "derivative"]) {
    for (const table of children(root, kind + "Table")) {
      for (const row of children(table, kind + "Transaction")) {
        const date = text(row, "transactionDate", "value");
        const code = text(row, "transactionCoding", "transactionCode");
        if (!validDate(date) || !code || !/^[A-Z]$/.test(code)) throw invalid();
        const shares = numeric(text(row, "transactionAmounts", "transactionShares", "value"));
        const price = numeric(text(row, "transactionAmounts", "transactionPricePerShare", "value"));
        if (shares === null || price === null) warnings.add("Quantity or price missing. Check the filing footnotes.");
        transactions.push({
          date, code, type: labels[code] ?? "other", derivative: kind === "derivative",
          security: text(row, "securityTitle", "value"), shares, price_per_share: price,
          acquired_disposed: text(row, "transactionAmounts", "transactionAcquiredDisposedCode", "value"),
          shares_after: numeric(text(row, "postTransactionAmounts", "sharesOwnedFollowingTransaction", "value")),
          ownership: text(row, "ownershipNature", "directOrIndirectOwnership", "value"),
        });
      }
    }
  }
  const plan = text(root, "aff10b5One");
  if (plan !== null && !["true", "false", "1", "0"].includes(plan)) throw invalid();
  if (form === "4/A") warnings.add("Amendment. Do not sum with the original without reconciling the filings.");
  if (!transactions.length) warnings.add("No transaction rows in this ownership document.");
  return { owners, plan_10b5_1: plan === null ? null : ["true", "1"].includes(plan), transactions, warnings: [...warnings] };
}
