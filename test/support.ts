/** An isolated data directory and a fake network, installed for each test. */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { main } from "../src/cli.js";
import { loadContext, type Context } from "../src/context.js";
import { FinAnalysisError } from "../src/errors.js";
import type { Json } from "../src/json.js";

export const HTTP = (status: number, body: unknown = {}) => ({ http: status, body });
export type Reply = unknown | ((params: Record<string, string>) => unknown);

export interface Harness {
  home: string;
  context: Context;
  /** Replies by Finnhub path ("quote") or Alpha Vantage function ("SPLITS"). */
  api: Record<string, Reply>;
  /** The names requested so far. */
  calls: string[];
  requests: { url: URL; init?: RequestInit }[];
  count(name: string): number;
  cli(...argv: string[]): Promise<{ code: number; result: Json }>;
}

const realFetch = globalThis.fetch;
const realEnv = { ...process.env };
const realWarn = console.error;

export function useHarness(config: Json = {}, keys = { finnhub: "fh-key", alphaVantage: "av-key" }): Harness {
  const harness = {} as Harness;
  beforeEach(() => {
    harness.home = mkdtempSync(join(tmpdir(), "fin-analysis-"));
    harness.api = { "stock/profile2": { name: "Apple Inc.", currency: "USD", estimateCurrency: "USD" } };
    harness.calls = [];
    harness.requests = [];
    harness.count = (name) => harness.calls.filter((call) => call === name).length;
    Object.assign(process.env, {
      FIN_ANALYSIS_HOME: harness.home,
      SEC_USER_AGENT: "Fin Analysis Tests test@example.org",
      FINNHUB_API_KEY: keys.finnhub, // set even when empty, so a developer's .env is ignored
      ALPHA_VANTAGE_API_KEY: keys.alphaVantage,
    });
    writeFileSync(join(harness.home, "config.json"), JSON.stringify({ stocks: ["AAPL"], ...config }));
    harness.context = loadContext();
    harness.cli = async (...argv) => {
      let output = "";
      const code = await main(argv, (text) => (output += text));
      return { code, result: JSON.parse(output) };
    };
    console.error = () => {};
    globalThis.fetch = (async (input: URL, init?: RequestInit) => {
      const url = new URL(input);
      harness.requests.push({ url, init });
      return respond(harness, url);
    }) as typeof fetch;
  });
  afterEach(() => {
    harness.context.db.close();
    rmSync(harness.home, { recursive: true, force: true });
  });
  after(() => {
    globalThis.fetch = realFetch;
    console.error = realWarn;
    // Restore in place: child processes do not see a replaced process.env.
    for (const name of Object.keys(process.env)) if (!(name in realEnv)) delete process.env[name];
    Object.assign(process.env, realEnv);
  });
  return harness;
}

function respond(harness: Harness, url: URL): Response {
  const params = Object.fromEntries(url.searchParams);
  const name = params["function"] ?? url.pathname.replace("/api/v1/", "");
  harness.calls.push(name);
  if (!(name in harness.api)) throw new Error(`unexpected request: ${name}`);
  let reply = harness.api[name];
  if (typeof reply === "function") reply = reply(params);
  if (reply instanceof Error) throw reply;
  if (typeof reply === "object" && reply !== null && "http" in reply) {
    const { http, body } = reply as ReturnType<typeof HTTP>;
    if (http === 204) return new Response(null, { status: http });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status: http });
  }
  return Response.json(reply);
}

export async function assertCode(code: string, action: () => unknown): Promise<FinAnalysisError> {
  try {
    await action();
  } catch (error) {
    assert.ok(error instanceof FinAnalysisError, String(error));
    assert.equal(error.code, code, error.message);
    return error;
  }
  assert.fail(`expected ${code}`);
}

/** A Finnhub article published an hour ago. */
export function article(headline = "Apple beats estimates", id: number | string = 1, extra: Json = {}): Json {
  const datetime = Math.floor(Date.now() / 1000) - 3600;
  return { headline, summary: "", url: `https://example.com/${id}`, source: "Test", datetime, ...extra };
}
