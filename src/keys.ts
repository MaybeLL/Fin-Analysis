/**
 * API-key management. Precedence, highest first:
 *   1. environment variables (also populated from a .env file)
 *   2. the sqlite `settings` table (written by `fin-analysis init`)
 *   3. config.json `api_keys`
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type { Database } from "./core/db.js";
import type { Json } from "./json.js";
import { homeDir } from "./paths.js";

export type Provider = "alpha_vantage" | "finnhub";
export type KeySource = "env" | "sqlite" | "config" | "none";

export const PROVIDERS: Provider[] = ["alpha_vantage", "finnhub"];
export const ENV_VARS: Record<Provider, string> = {
  alpha_vantage: "ALPHA_VANTAGE_API_KEY",
  finnhub: "FINNHUB_API_KEY",
};
export const LABELS: Record<Provider, string> = { alpha_vantage: "Alpha Vantage", finnhub: "Finnhub" };
const SETTING_KEYS: Record<Provider, string> = {
  alpha_vantage: "alpha_vantage_api_key",
  finnhub: "finnhub_api_key",
};

const isRealKey = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "" && !value.startsWith("YOUR_");

/** Minimal KEY=VALUE parser. Ignores blanks, comments, and an "export " prefix. */
export function parseEnv(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([^#=\s][^=]*?)\s*=\s*(.*?)\s*$/.exec(line);
    if (match) result[match[1]!] = match[2]!.replace(/^"+|"+$/g, "").replace(/^'+|'+$/g, "");
  }
  return result;
}

/** Load ./.env, then the one in the data directory, without overriding real environment variables. */
export function loadDotenv(): void {
  for (const file of new Set([resolve(".env"), join(homeDir(), ".env")])) {
    if (!existsSync(file)) continue;
    for (const [name, value] of Object.entries(parseEnv(readFileSync(file, "utf8")))) {
      process.env[name] ??= value;
    }
  }
}

export function resolveKey(provider: Provider, config: Json, db: Database): { value: string | null; source: KeySource } {
  const fromEnv = process.env[ENV_VARS[provider]];
  if (isRealKey(fromEnv)) return { value: fromEnv, source: "env" };
  const stored = db.getSetting(SETTING_KEYS[provider]);
  if (isRealKey(stored)) return { value: stored, source: "sqlite" };
  const configured = config["api_keys"]?.[provider];
  if (isRealKey(configured)) return { value: configured, source: "config" };
  return { value: null, source: "none" };
}

export function saveToDatabase(db: Database, provider: Provider, value: string): void {
  db.setSetting(SETTING_KEYS[provider], value);
}

/** Insert or replace a key in a .env file, preserving the other lines. */
export function saveToEnv(provider: Provider, value: string, path: string): void {
  const name = ENV_VARS[provider];
  const lines = existsSync(path) ? readFileSync(path, "utf8").replace(/\r?\n$/, "").split(/\r?\n/) : [];
  const isTarget = (line: string) => new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`).test(line);
  const entry = `${name}=${value}`;
  const updated = lines.some(isTarget) ? lines.map((line) => (isTarget(line) ? entry : line)) : [...lines, entry];
  writeFileSync(path, `${updated.join("\n")}\n`, { mode: 0o600 });
}

export function mask(value: string | null): string | null {
  if (!value) return null;
  return value.length > 6 ? `${value.slice(0, 4)}…${value.slice(-2)}` : "***";
}
