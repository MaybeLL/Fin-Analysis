import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export function expandHome(path: string): string {
  return resolve(path.replace(/^~(?=$|[\\/])/, homedir()));
}

/** Base directory for all data, created on demand. Override with FIN_ANALYSIS_HOME. */
export function homeDir(): string {
  const path = expandHome(process.env["FIN_ANALYSIS_HOME"] || join(homedir(), ".fin-analysis"));
  mkdirSync(path, { recursive: true, mode: 0o700 }); // holds API keys
  return path;
}

export const defaultDbPath = () => join(homeDir(), "stock_news.db");
export const defaultConfigPath = () => join(homeDir(), "config.json");
