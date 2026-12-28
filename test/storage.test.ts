import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { Database } from "../src/core/db.js";
import type { ScoredNewsItem } from "../src/core/models.js";
import { daysAgo } from "../src/core/times.js";
import { parseEnv, saveToEnv } from "../src/keys.js";
import { assertCode } from "./support.js";

let dir: string;
let path: string;
let opened: Database[];
/** Windows cannot delete files that are still open, so every database is closed after the test. */
function open(): Database {
  const db = new Database(path);
  opened.push(db);
  return db;
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fin-analysis-"));
  path = join(dir, "news.db");
  opened = [];
});
afterEach(() => {
  opened.forEach((db) => db.close());
  rmSync(dir, { recursive: true, force: true });
});

const item = (title = "t", url = "https://example.com/1", publishTime = new Date()): ScoredNewsItem => ({
  title, url, publishTime, content: "c", source: "s", sentimentScore: 0, sentimentLabel: "neutral",
});

test("the same article is kept once for each symbol", () => {
  const db = open();
  for (const symbol of ["AAPL", "MSFT", "AAPL"]) db.saveNews(symbol, [item()]);
  assert.equal(db.getRecentNews("AAPL", 7).length, 1);
  assert.equal(db.getRecentNews("MSFT", 7).length, 1);
});

test("articles without a URL do not overwrite each other", () => {
  const db = open();
  db.saveNews("AAPL", [item("one", ""), item("two", "")]);
  assert.equal(db.getRecentNews("AAPL", 7).length, 2);
});

test("symbols are case-insensitive and validated", async () => {
  const db = open();
  db.saveNews(" msft ", [item()]);
  assert.equal(db.getRecentNews("MSFT", 7).length, 1);
  await assertCode("BAD_INPUT", () => db.getRecentNews("not a symbol", 7));
});

test("the look-back window is exact", () => {
  const db = open();
  db.saveNews("AAPL", [item("in", "u1", daysAgo(23 / 24)), item("out", "u2", daysAgo(25 / 24))]);
  assert.deepEqual(db.getRecentNews("AAPL", 1).map((row) => row.title), ["in"]);
});

test("data survives reopening", () => {
  const first = open();
  first.setSetting("k", "v1");
  first.setSetting("k", "v2");
  first.saveCached("quote", "aapl", { price: 1 });
  const second = open();
  assert.equal(second.getSetting("k"), "v2");
  assert.deepEqual(second.getCached("quote", "AAPL")?.payload, { price: 1 });
  assert.equal(second.getSetting("missing"), null);
});

test("incompatible databases are refused and left untouched", async () => {
  for (const setup of ["PRAGMA user_version = 2", "PRAGMA user_version = 99", "CREATE TABLE news (id INTEGER)"]) {
    const file = join(dir, `${setup.length}.db`);
    const raw = new DatabaseSync(file);
    raw.exec(setup);
    raw.close();
    const before = readFileSync(file);
    await assertCode("BAD_DATABASE", () => new Database(file));
    assert.deepEqual(readFileSync(file), before);
  }
  writeFileSync(path, "this is not a database, but it is long enough to look at");
  await assertCode("BAD_DATABASE", () => new Database(path));
});

test(".env files are parsed and updated in place", () => {
  assert.deepEqual(parseEnv("# note\n\nexport A = \"x y\"\r\nB='z'\nC=a=b\nbroken"), { A: "x y", B: "z", C: "a=b" });
  const file = join(dir, ".env");
  saveToEnv("finnhub", "one", file);
  assert.equal(readFileSync(file, "utf8"), "FINNHUB_API_KEY=one\n");
  writeFileSync(file, "# keep\nexport FINNHUB_API_KEY=old\nOTHER=1\n");
  saveToEnv("finnhub", "two", file);
  saveToEnv("alpha_vantage", "three", file);
  assert.equal(readFileSync(file, "utf8"), "# keep\nFINNHUB_API_KEY=two\nOTHER=1\nALPHA_VANTAGE_API_KEY=three\n");
  assert.ok(existsSync(file));
});
