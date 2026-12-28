import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { Database } from "./core/db.js";
import { FinAnalysisError } from "./errors.js";
import { isObject, type Json } from "./json.js";
import { ENV_VARS, LABELS, PROVIDERS, resolveKey, type Provider } from "./keys.js";
import { defaultConfigPath } from "./paths.js";

const DEFAULT_CONFIG: Json = {
  stocks: ["AAPL", "GOOGL", "MSFT", "TSLA"],
  api_keys: { alpha_vantage: "YOUR_ALPHA_VANTAGE_API_KEY", finnhub: "YOUR_FINNHUB_API_KEY" },
  aliases: {},
  news_providers: ["finnhub"],
};

/** Everything a query needs: configuration, storage, and API keys. */
export class Context {
  constructor(
    readonly config: Json,
    readonly configPath: string,
    readonly db: Database,
  ) {}

  /** Alpha Vantage is opt-in: its news needs a paid plan, and trying would waste the daily quota. */
  get newsProviders(): Provider[] {
    const providers: unknown = this.config["news_providers"] ?? DEFAULT_CONFIG["news_providers"];
    if (!Array.isArray(providers) || providers.length === 0 || !providers.every((p) => PROVIDERS.includes(p))) {
      throw this.#badConfig(`news_providers must list one or more of: ${PROVIDERS.join(", ")}`);
    }
    return providers;
  }

  get stocks(): string[] {
    return this.#strings(this.config["stocks"] ?? [], "stocks");
  }

  aliases(symbol: string): string[] {
    return this.#strings(this.config["aliases"]?.[symbol] ?? [], `aliases.${symbol}`);
  }

  apiKey(provider: Provider): string | null {
    return resolveKey(provider, this.config, this.db).value;
  }

  requireApiKey(provider: Provider): string {
    const key = this.apiKey(provider);
    if (key) return key;
    throw new FinAnalysisError(
      `No ${LABELS[provider]} API key is configured. Run \`fin-analysis init\`, or set ${ENV_VARS[provider]}.`,
      "NO_API_KEY",
    );
  }

  #strings(value: unknown, name: string): string[] {
    if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) {
      throw this.#badConfig(`${name} must be a list of strings`);
    }
    return value;
  }

  #badConfig(problem: string): FinAnalysisError {
    return new FinAnalysisError(`Config file ${this.configPath}: ${problem}.`, "BAD_CONFIG");
  }
}

export function loadContext(configPath: string = defaultConfigPath(), dbPath?: string): Context {
  return new Context(loadConfig(configPath), configPath, new Database(dbPath));
}

/** Read the config file, creating it with defaults on first use. */
function loadConfig(path: string): Json {
  if (!existsSync(path)) {
    writeFileSync(path, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`);
    return structuredClone(DEFAULT_CONFIG);
  }
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new FinAnalysisError(`Config file ${path} is not valid JSON: ${(error as Error).message}`, "BAD_CONFIG");
  }
  if (!isObject(config)) throw new FinAnalysisError(`Config file ${path} must contain a JSON object.`, "BAD_CONFIG");
  return config;
}
