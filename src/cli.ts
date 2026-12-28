/**
 * Command-line interface, designed to be called by AI agents and scripts: every command
 * prints a single JSON object to stdout and exits non-zero on failure. Everything else
 * goes to stderr.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

import { Context, loadContext } from "./context.js";
import { Database } from "./core/db.js";
import { classify } from "./core/lexicon.js";
import { normalizeSymbol, round } from "./core/validation.js";
import { EARNINGS_MAX_AGE, getEarnings } from "./earnings.js";
import { FinAnalysisError } from "./errors.js";
import { FILINGS_MAX_AGE, getFilings } from "./filings.js";
import { FUNDAMENTALS_MAX_AGE, getFundamentals } from "./fundamentals.js";
import { getPriceHistory, HISTORY_MAX_AGE } from "./history.js";
import { getInsiders } from "./insiders.js";
import type { Json } from "./json.js";
import * as keys from "./keys.js";
import type { Provider } from "./keys.js";
import { getMacro, MACRO_MAX_AGE } from "./macro.js";
import { collectNews, getNews, getSentimentReport, getStoredReport, NEWS_MAX_AGE, type SourceStatus } from "./news.js";
import { getQuote, QUOTE_MAX_AGE } from "./quotes.js";
import { getShortInterest, SHORT_INTEREST_MAX_AGE } from "./short-interest.js";
import { installSkill, projectSkillsDir } from "./skill.js";
import { getStatements, STATEMENTS_MAX_AGE } from "./statements.js";

interface Option {
  help: string;
  /** Placeholder shown in the help; options without one are flags. */
  value?: string;
}

interface Command {
  usage: string;
  help: string;
  options?: Record<string, Option>;
  /** Returns the JSON to print; a result with an `error` field makes the exit code 1. */
  run(args: Args): Promise<Json> | Json;
}

class Args {
  readonly #databases: Database[] = [];

  constructor(
    readonly positionals: string[],
    readonly values: Record<string, string | boolean | undefined>,
  ) {}

  text(name: string): string | undefined {
    return this.values[name] as string | undefined;
  }

  flag(name: string): boolean {
    return this.values[name] === true;
  }

  number(name: string): number | undefined {
    const value = this.text(name);
    if (value === undefined) return undefined;
    if (!/^-?\d+$/.test(value)) throw badInput(`--${name} must be a whole number, got ${JSON.stringify(value)}.`);
    return Number(value);
  }

  /** The only positional argument. */
  single(what: string): string {
    const [value, ...rest] = this.positionals;
    if (value === undefined) throw badInput(`Missing argument: ${what}.`);
    if (rest.length > 0) throw badInput(`Expected one ${what}, got ${this.positionals.length}. Quote text with spaces.`);
    return value;
  }

  context(): Context {
    const context = loadContext(this.text("config"), this.text("db"));
    this.#databases.push(context.db);
    return context;
  }

  database(): Database {
    const db = new Database(this.text("db"));
    this.#databases.push(db);
    return db;
  }

  /** Release everything the command opened. */
  close(): void {
    for (const db of this.#databases.splice(0)) db.close();
  }
}

const badInput = (message: string) => new FinAnalysisError(message, "BAD_INPUT");

const DB: Record<string, Option> = { db: { value: "PATH", help: "SQLite database to use." } };
const COMMON: Record<string, Option> = { config: { value: "PATH", help: "Config file to use." }, ...DB };
const maxAge = (minutes: number): Record<string, Option> => ({
  "max-age": { value: "MINUTES", help: `Reuse data fetched within this time (default ${minutes}; 0 forces a refresh).` },
});
const DAYS: Record<string, Option> = { days: { value: "N", help: "Look-back window (default 7, at most 30)." } };

const OBSERVATIONS = { limit: { value: "N", help: "Latest observations first (default 6, at most 24)." } };

const marketData = (
  help: string,
  defaultMaxAge: number,
  query: (context: Context, symbol: string, maxAgeMinutes?: number) => Promise<Json>,
): Command => ({
  usage: "SYMBOL",
  help,
  options: { ...maxAge(defaultMaxAge), ...COMMON },
  run: (args) => query(args.context(), args.single("SYMBOL"), args.number("max-age")),
});

export const COMMANDS: Record<string, Command> = {
  quote: marketData("Print the latest price.", QUOTE_MAX_AGE, getQuote),
  fundamentals: marketData(
    "Print valuation, profitability, growth, and quarterly trends.", FUNDAMENTALS_MAX_AGE, getFundamentals,
  ),
  earnings: marketData(
    "Print the next earnings date and recent results against estimates.", EARNINGS_MAX_AGE, getEarnings,
  ),
  filings: {
    usage: "SYMBOL",
    help: "Print recent SEC filings and original document links. Set SEC_USER_AGENT.",
    options: {
      form: { value: "FORMS", help: "Exact form names separated by commas, e.g. 10-K,10-Q,8-K." },
      limit: { value: "N", help: "Maximum filings (default 10, at most 100)." },
      ...maxAge(FILINGS_MAX_AGE), ...COMMON,
    },
    run: (a) => getFilings(a.context(), a.single("SYMBOL"), a.text("form"), a.number("limit"), a.number("max-age")),
  },
  statements: {
    usage: "SYMBOL",
    help: "Print selected income, balance sheet and cash flow figures from SEC XBRL. Set SEC_USER_AGENT.",
    options: {
      period: { value: "annual|quarterly", help: "Fiscal periods (default annual)." },
      currency: { value: "CODE", help: "Select a currency disclosed by the issuer, without conversion." },
      limit: { value: "N", help: "Maximum periods (default 4, at most 8)." },
      ...maxAge(STATEMENTS_MAX_AGE), ...COMMON,
    },
    run: (a) => getStatements(a.context(), a.single("SYMBOL"), a.text("period"), a.number("limit"),
      a.number("max-age"), a.text("currency")),
  },
  insiders: {
    usage: "SYMBOL",
    help: "Print insider transactions from SEC Form 4 and 4/A. Set SEC_USER_AGENT.",
    options: {
      limit: { value: "N", help: "Maximum ownership filings (default 5, at most 20)." },
      ...maxAge(FILINGS_MAX_AGE), ...COMMON,
    },
    run: (a) => getInsiders(a.context(), a.single("SYMBOL"), a.number("limit"), a.number("max-age")),
  },
  "short-interest": {
    usage: "SYMBOL",
    help: "Print FINRA short interest by settlement date (no API key).",
    options: { ...OBSERVATIONS, ...maxAge(SHORT_INTEREST_MAX_AGE), ...COMMON },
    run: (args) => getShortInterest(args.context(), args.single("SYMBOL"), args.number("limit"), args.number("max-age")),
  },
  macro: {
    usage: "treasury|cpi|unemployment|payrolls",
    help: "Print US Treasury yields or monthly BLS indicators (no API key).",
    options: { ...OBSERVATIONS, ...maxAge(MACRO_MAX_AGE), ...COMMON },
    run: (args) => getMacro(args.context(), args.single("indicator"), args.number("limit"), args.number("max-age")),
  },
  history: {
    usage: "SYMBOL",
    help: "Print past prices with returns, range, and drawdown.",
    options: {
      interval: { value: "daily|weekly", help: "daily: last 100 trading days (default); weekly: up to 10 years." },
      limit: { value: "N", help: "Number of bars (default 100 daily, 52 weekly)." },
      ...maxAge(HISTORY_MAX_AGE),
      ...COMMON,
    },
    run: (args) =>
      getPriceHistory(args.context(), args.single("SYMBOL"), {
        interval: args.text("interval"),
        limit: args.number("limit"),
        maxAgeMinutes: args.number("max-age"),
      }),
  },
  news: {
    usage: "SYMBOL",
    help: "Print recent news, fetching it when stored news is stale.",
    options: {
      ...DAYS,
      limit: { value: "N", help: "Maximum number of articles (default 20, at most 100)." },
      "include-unrelated": { help: "Keep articles that never mention the company." },
      ...maxAge(NEWS_MAX_AGE),
      ...COMMON,
    },
    run: (args) =>
      getNews(args.context(), args.single("SYMBOL"), {
        days: args.number("days"),
        limit: args.number("limit"),
        maxAgeMinutes: args.number("max-age"),
        includeUnrelated: args.flag("include-unrelated"),
      }),
  },
  report: {
    usage: "SYMBOL",
    help: "Summarize news sentiment, fetching news when stored news is stale.",
    options: {
      days: { value: "N", help: "Look-back window (default 7; more than 30 needs --offline)." },
      offline: { help: "Use stored news only, without fetching." },
      ...maxAge(NEWS_MAX_AGE),
      ...COMMON,
    },
    run: (args) => {
      const symbol = args.single("SYMBOL");
      return args.flag("offline")
        ? getStoredReport(args.context(), symbol, args.number("days"))
        : getSentimentReport(args.context(), symbol, args.number("days"), args.number("max-age"));
    },
  },
  collect: {
    usage: "[SYMBOL...]",
    help: "Fetch and store news for several symbols (default: `stocks` in the config).",
    options: {
      "no-input": { help: "Never ask for a missing API key, even in a terminal." },
      ...COMMON,
    },
    run: collect,
  },
  analyze: {
    usage: "TEXT",
    help: "Score the sentiment of any text. Needs no API key.",
    run: (args) => {
      const text = args.single("TEXT");
      if (!text.trim()) throw badInput("No text provided to analyze.");
      const { score, label } = classify(text);
      return { text, score: round(score, 4), label };
    },
  },
  init: {
    usage: "",
    help: "Set API keys. Asks for them in a terminal, or takes them as options.",
    options: {
      finnhub: { value: "KEY", help: "Finnhub API key." },
      "alpha-vantage": { value: "KEY", help: "Alpha Vantage API key, for price history." },
      env: { help: "Also write the keys to ./.env." },
      "env-file": { value: "PATH", help: "Also write the keys to this file." },
      ...DB,
    },
    run: init,
  },
  "install-skill": {
    usage: "",
    help: "Install the shared skill in ~/.agents/skills and link it to detected agents.",
    options: {
      project: { help: "Install only in ./.claude/skills." },
      dir: { value: "PATH", help: "Install only in this skills directory, without linking agents." },
      force: { help: "Replace edits at the install destination. Conflicting agent entries are kept." },
    },
    run: (args) => {
      const dir = args.text("dir");
      if (dir !== undefined && args.flag("project")) throw badInput("Use either --project or --dir, not both.");
      return installSkill(args.flag("project") ? projectSkillsDir() : dir, args.flag("force"));
    },
  },
  config: {
    usage: "",
    help: "Print the configuration and where each API key comes from, with keys masked.",
    options: COMMON,
    run: (args) => {
      const context = args.context();
      const resolved = keys.PROVIDERS.map((p) => [p, keys.resolveKey(p, context.config, context.db)] as const);
      return {
        config_path: context.configPath,
        db: context.db.path,
        api_keys: Object.fromEntries(resolved.map(([p, k]) => [p, { source: k.source, value: keys.mask(k.value) }])),
        config: {
          ...context.config,
          api_keys: Object.fromEntries(resolved.map(([p, k]) => [p, keys.mask(k.value)])),
        },
      };
    },
  },
};

async function collect(args: Args): Promise<Json> {
  const context = args.context();
  // First-run convenience in a terminal; never blocks an agent.
  const missing = context.newsProviders.filter((provider) => !context.apiKey(provider));
  if (missing.length > 0 && isInteractive() && !args.flag("no-input")) {
    persistKeys(await promptKeys(context.db, context.config, missing), context.db);
  }

  const symbols = (args.positionals.length > 0 ? args.positionals : context.stocks).map(normalizeSymbol);
  const sources: Record<string, Record<string, SourceStatus>> = {};
  const failed: Record<string, { code: string; message: string }> = {};
  for (const symbol of symbols) {
    try {
      sources[symbol] = await collectNews(context, symbol);
    } catch (error) {
      if (!(error instanceof FinAnalysisError)) throw error;
      failed[symbol] = { code: error.code, message: error.message };
    }
  }

  const collected = Object.fromEntries(
    Object.entries(sources).map(([symbol, statuses]) => [
      symbol,
      Object.values(statuses).reduce((sum, status) => sum + (status.fetched ?? 0), 0),
    ]),
  );
  const result = {
    collected,
    total: Object.values(collected).reduce((a, b) => a + b, 0),
    sources,
    db: context.db.path,
  };
  const [first] = Object.values(failed);
  if (!first) return result;
  return {
    ...result,
    failed,
    error: `Collection failed for ${Object.keys(failed).join(", ")}: ${first.message}`,
    code: first.code,
  };
}

async function init(args: Args): Promise<Json> {
  const db = args.database();
  const given: Partial<Record<Provider, string>> = {};
  if (args.text("alpha-vantage")) given.alpha_vantage = args.text("alpha-vantage")!;
  if (args.text("finnhub")) given.finnhub = args.text("finnhub")!;

  if (Object.keys(given).length === 0 && !isInteractive()) {
    throw new FinAnalysisError(
      "No API keys provided and no terminal to ask in. Pass --finnhub/--alpha-vantage, set " +
        "FINNHUB_API_KEY/ALPHA_VANTAGE_API_KEY, or run `fin-analysis init` in a terminal.",
      "NO_INPUT",
    );
  }
  const entries = Object.keys(given).length > 0 ? given : await promptKeys(db, {}, ["finnhub", "alpha_vantage"]);
  if (Object.keys(entries).length === 0) return { ok: true, written: {}, note: "No keys entered; nothing changed." };
  const envFile = args.text("env-file") ?? (args.flag("env") ? ".env" : undefined);
  return { ok: true, written: persistKeys(entries, db, envFile && resolve(envFile)) };
}

const isInteractive = () => Boolean(process.stdin.isTTY && process.stdout.isTTY);

/** Ask for keys on stderr. Returns only the ones the user entered. */
async function promptKeys(db: Database, config: Json, providers: Provider[]) {
  const entries: Partial<Record<Provider, string>> = {};
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  terminal.on("SIGINT", () => process.exit(130));
  const ended = new Promise<null>((done) => terminal.once("close", () => done(null))); // Ctrl+D
  console.error("Enter API keys (press Enter to keep the current value):");
  for (const provider of providers) {
    const { value, source } = keys.resolveKey(provider, config, db);
    const hint = value ? `[current: ${keys.mask(value)} via ${source}]` : "[not set]";
    const answer = await Promise.race([terminal.question(`  ${keys.LABELS[provider]} API key ${hint}: `), ended]);
    if (answer === null) {
      process.stderr.write("\n");
      break; // keep what was entered so far
    }
    if (answer.trim()) entries[provider] = answer.trim();
  }
  terminal.close();
  return entries;
}

function persistKeys(entries: Partial<Record<Provider, string>>, db: Database, envFile?: string): Json {
  return Object.fromEntries(
    Object.entries(entries).map(([name, value]) => {
      const provider = name as Provider;
      keys.saveToDatabase(db, provider, value);
      if (envFile) keys.saveToEnv(provider, value, envFile);
      return [provider, { value: keys.mask(value), targets: ["sqlite", ...(envFile ? [envFile] : [])] }];
    }),
  );
}

function version(): string {
  return JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
}

function columns(rows: [string, string][]): string {
  const width = Math.max(...rows.map(([left]) => left.length));
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`).join("\n");
}

function help(name?: string): string {
  const command = name === undefined ? undefined : COMMANDS[name];
  if (!command) {
    const rows = Object.entries(COMMANDS).map(([n, c]): [string, string] => [`${n} ${c.usage}`.trim(), c.help]);
    return [
      "US stocks, earnings, news, short interest, and macro data. Every command prints JSON.",
      "",
      "Usage: fin-analysis <command> [options]",
      "",
      "Commands:",
      columns(rows),
      "",
      "Run `fin-analysis <command> --help` for its options, or `fin-analysis --version`.",
      "",
    ].join("\n");
  }
  const options = Object.entries(command.options ?? {}).map(([option, { value, help: text }]): [string, string] => [
    `--${option}${value ? ` ${value}` : ""}`,
    text,
  ]);
  return [
    `Usage: fin-analysis ${name} ${command.usage}${options.length ? " [options]" : ""}`.replace(/ {2,}/g, " "),
    "",
    command.help,
    ...(options.length ? ["", "Options:", columns(options)] : []),
    "",
  ].join("\n");
}

function parse(command: Command, argv: string[]): Args | "help" {
  const options = Object.fromEntries(
    Object.entries(command.options ?? {}).map(([name, { value }]) => [
      name,
      { type: value ? ("string" as const) : ("boolean" as const) },
    ]),
  );
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { ...options, help: { type: "boolean", short: "h" } },
      allowPositionals: true,
    });
  } catch (error) {
    throw badInput((error as Error).message);
  }
  if (parsed.values["help"]) return "help";
  if (command.usage === "" && parsed.positionals.length > 0) {
    throw badInput(`Unexpected argument: ${parsed.positionals[0]}`);
  }
  return new Args(parsed.positionals, parsed.values as Record<string, string | boolean | undefined>);
}

/** Run a command and return the exit code. */
export async function main(argv: string[], write = (text: string): unknown => process.stdout.write(text)): Promise<number> {
  const emit = (result: Json) => write(`${JSON.stringify(result, null, 2)}\n`);
  try {
    const [name, ...rest] = argv;
    if (name === undefined || name === "help" || name === "--help" || name === "-h") {
      write(help());
      return 0;
    }
    if (name === "--version" || name === "-v") {
      write(`${version()}\n`);
      return 0;
    }
    const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
    if (!command) throw badInput(`Unknown command: ${name}. Run \`fin-analysis --help\` for the list.`);
    const args = parse(command, rest);
    if (args === "help") {
      write(help(name));
      return 0;
    }
    keys.loadDotenv(); // before anything reads keys
    try {
      const result = await command.run(args);
      emit(result);
      return "error" in result ? 1 : 0;
    } finally {
      args.close();
    }
  } catch (error) {
    if (error instanceof FinAnalysisError) {
      emit({ error: error.message, code: error.code });
    } else {
      console.error(error);
      emit({ error: error instanceof Error ? error.message : String(error), code: "INTERNAL_ERROR" });
    }
    return 1;
  }
}
