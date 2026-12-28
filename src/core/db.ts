import { DatabaseSync } from "node:sqlite";

import { FinAnalysisError } from "../errors.js";
import type { Json } from "../json.js";
import { defaultDbPath } from "../paths.js";
import type { ScoredNewsItem } from "./models.js";
import { daysAgo, toDb } from "./times.js";
import { normalizeSymbol } from "./validation.js";

/** The last Python version of this tool used this same schema; its earlier ones are not supported. */
const SCHEMA_VERSION = 3;

const SCHEMA = `
  CREATE TABLE news (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    stock_symbol TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT,
    url TEXT,
    source TEXT,
    publish_time DATETIME,
    sentiment_score REAL,
    sentiment_label TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  -- One row per article per symbol; articles without a URL are identified by title and time.
  CREATE UNIQUE INDEX news_identity
    ON news (stock_symbol, COALESCE(NULLIF(url, ''), title || '|' || publish_time));
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  -- Last successful fetch, which tells "no news" apart from "never fetched".
  CREATE TABLE collections (
    stock_symbol TEXT NOT NULL,
    provider TEXT NOT NULL,
    window_days INTEGER NOT NULL,
    collected_at DATETIME NOT NULL,
    incomplete_dates TEXT NOT NULL,
    PRIMARY KEY (stock_symbol, provider)
  );
  -- Latest response per kind of market data, stored as JSON.
  CREATE TABLE cache (
    kind TEXT NOT NULL,
    stock_symbol TEXT NOT NULL,
    payload TEXT NOT NULL,
    fetched_at DATETIME NOT NULL,
    PRIMARY KEY (kind, stock_symbol)
  );
`;

export interface NewsRow {
  title: string;
  content: string | null;
  url: string | null;
  source: string | null;
  publish_time: string;
  sentiment_score: number | null;
  sentiment_label: string | null;
}

export interface Collection {
  windowDays: number;
  collectedAt: string;
  incompleteDates: string[];
}

export class Database {
  readonly path: string;
  readonly #db: DatabaseSync;

  constructor(path: string = defaultDbPath()) {
    this.path = path;
    let db: DatabaseSync | undefined;
    try {
      this.#db = db = new DatabaseSync(path);
      this.#db.exec("PRAGMA busy_timeout = 5000"); // agents run several commands at once
      this.#initialize();
    } catch (error) {
      db?.close();
      if (error instanceof FinAnalysisError) throw error;
      throw new FinAnalysisError(`Could not open the database ${path}: ${(error as Error).message}`, "BAD_DATABASE");
    }
  }

  close(): void {
    this.#db.close();
  }

  #initialize(): void {
    if (this.#version() === SCHEMA_VERSION) return;
    this.#transaction(() => {
      if (this.#version() === SCHEMA_VERSION) return; // another process got here first
      const hasTables = this.#db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'news'").get();
      if (this.#version() !== 0 || hasTables) {
        throw new FinAnalysisError(
          `The database ${this.path} was created by an incompatible version. Move it away and run ` +
            "`fin-analysis init` to start fresh.",
          "BAD_DATABASE",
        );
      }
      this.#db.exec(SCHEMA);
      this.#db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    });
  }

  #version(): number {
    return Number(this.#db.prepare("PRAGMA user_version").get()?.["user_version"]);
  }

  #transaction(work: () => void): void {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  getSetting(key: string): string | null {
    const row = this.#db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
    return (row?.["value"] as string | null | undefined) ?? null;
  }

  setSetting(key: string, value: string): void {
    this.#db
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
      )
      .run(key, value);
  }

  saveNews(symbol: string, items: ScoredNewsItem[]): void {
    const stockSymbol = normalizeSymbol(symbol);
    const insert = this.#db.prepare(
      `INSERT OR REPLACE INTO news
       (stock_symbol, title, content, url, source, publish_time, sentiment_score, sentiment_label)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.#transaction(() => {
      for (const n of items) {
        insert.run(
          stockSymbol, n.title, n.content, n.url, n.source, toDb(n.publishTime), n.sentimentScore, n.sentimentLabel,
        );
      }
    });
  }

  /** Newest first. */
  getRecentNews(symbol: string, days: number): NewsRow[] {
    return this.#db
      .prepare(
        `SELECT title, content, url, source, publish_time, sentiment_score, sentiment_label FROM news
         WHERE stock_symbol = ? AND publish_time >= ? ORDER BY publish_time DESC`,
      )
      .all(normalizeSymbol(symbol), toDb(daysAgo(days))) as unknown as NewsRow[];
  }

  /** Remember a successful fetch and return its timestamp. */
  recordCollection(symbol: string, provider: string, windowDays: number, incompleteDates: string[]): string {
    const collectedAt = toDb(new Date());
    this.#db
      .prepare(
        `INSERT OR REPLACE INTO collections (stock_symbol, provider, window_days, collected_at, incomplete_dates)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(normalizeSymbol(symbol), provider, windowDays, collectedAt, JSON.stringify(incompleteDates));
    return collectedAt;
  }

  getCollection(symbol: string, provider: string): Collection | null {
    const row = this.#db
      .prepare(
        "SELECT window_days, collected_at, incomplete_dates FROM collections WHERE stock_symbol = ? AND provider = ?",
      )
      .get(normalizeSymbol(symbol), provider);
    if (!row) return null;
    return {
      windowDays: Number(row["window_days"]),
      collectedAt: String(row["collected_at"]),
      incompleteDates: JSON.parse(String(row["incomplete_dates"])),
    };
  }

  /** Store the latest payload and return its timestamp. */
  saveCached(kind: string, symbol: string, payload: Json): string {
    const fetchedAt = toDb(new Date());
    this.#db
      .prepare("INSERT OR REPLACE INTO cache (kind, stock_symbol, payload, fetched_at) VALUES (?, ?, ?, ?)")
      .run(kind, normalizeSymbol(symbol), JSON.stringify(payload), fetchedAt);
    return fetchedAt;
  }

  getCached(kind: string, symbol: string): { payload: Json; fetchedAt: string } | null {
    const row = this.#db
      .prepare("SELECT payload, fetched_at FROM cache WHERE kind = ? AND stock_symbol = ?")
      .get(kind, normalizeSymbol(symbol));
    return row ? { payload: JSON.parse(String(row["payload"])), fetchedAt: String(row["fetched_at"]) } : null;
  }
}
