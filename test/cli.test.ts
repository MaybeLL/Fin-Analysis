import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { COMMANDS, main } from "../src/cli.js";
import { bundledSkill, installSkill } from "../src/skill.js";
import { article, assertCode, HTTP, useHarness } from "./support.js";

const BIN = fileURLToPath(new URL("../src/main.js", import.meta.url));

describe("commands", () => {
  const h = useHarness();

  test("analyze", async () => {
    const { code, result } = await h.cli("analyze", "Apple beats earnings");
    assert.deepEqual([code, result], [0, { text: "Apple beats earnings", score: 0.6667, label: "positive" }]);
    assert.equal((await h.cli("analyze", " ")).result["code"], "BAD_INPUT");
  });

  test("quote, fundamentals, earnings, and history reach their queries", async () => {
    const quote = { c: 10, t: 1798146000 };
    Object.assign(h.api, { quote, "stock/market-status": {}, "stock/metric": {}, "stock/earnings": {}, TIME_SERIES_DAILY: {} });
    const { code, result } = await h.cli("quote", "aapl", "--max-age", "5");
    assert.deepEqual([code, result["price"]], [0, 10]);
    for (const command of ["fundamentals", "earnings", "history"]) {
      const failed = await h.cli(command, "AAPL");
      assert.deepEqual([failed.code, failed.result["code"]], [1, "PROVIDER_ERROR"], command);
    }
  });

  test("news and report fetch on demand, unless offline", async () => {
    assert.equal((await h.cli("report", "AAPL", "--offline")).result["code"], "NOT_COLLECTED");
    h.api["company-news"] = [article(), article("Nike falls", 2)];
    const news = await h.cli("news", "aapl", "--limit=5", "--include-unrelated");
    assert.deepEqual([news.code, news.result["total_news"]], [0, 2]);
    const report = await h.cli("report", "AAPL");
    assert.deepEqual([report.result["total_news"], report.result["overall_sentiment"]], [1, "positive"]);
    assert.equal((await h.cli("report", "AAPL", "--days", "90", "--offline")).code, 0);
    assert.equal(h.count("company-news"), 1);
  });

  test("collect reports failures per symbol", async () => {
    h.api["company-news"] = ({ symbol }: Record<string, string>) => (symbol === "BAD" ? HTTP(429) : [article()]);
    const all = await h.cli("collect");
    assert.deepEqual([all.code, all.result["collected"]], [0, { AAPL: 1 }]);
    const some = await h.cli("collect", "msft", "bad");
    assert.equal(some.code, 1);
    assert.deepEqual(some.result["collected"], { MSFT: 1 });
    assert.equal(some.result["failed"].BAD.code, "RATE_LIMITED");
    assert.equal(some.result["code"], "RATE_LIMITED");
  });

  test("usage mistakes are JSON errors", async () => {
    for (const argv of [
      ["nope"], ["toString"], ["quote"], ["quote", "A", "B"], ["quote", "A", "--nope"], ["news", "A", "--days", "x"],
      ["news", "A", "--days"], ["config", "extra"], ["install-skill", "--project", "--dir", "x"],
    ]) {
      const { code, result } = await h.cli(...argv);
      assert.deepEqual([code, result["code"]], [1, "BAD_INPUT"], argv.join(" "));
    }
  });

  test("every command has help that lists its options", async () => {
    for (const [name, command] of Object.entries(COMMANDS)) {
      let output = "";
      assert.equal(await main([name, "--help"], (text) => (output += text)), 0);
      for (const option of Object.keys(command.options ?? {})) assert.ok(output.includes(`--${option}`));
    }
  });
});

describe("keys and config", () => {
  const h = useHarness({}, { finnhub: "", alphaVantage: "" });

  test("init stores keys and config masks them", async () => {
    assert.equal((await h.cli("init")).result["code"], "NO_INPUT");
    const envFile = join(h.home, "keys.env");
    const { code, result } = await h.cli("init", "--finnhub", "secret-key-123", "--env-file", envFile);
    assert.deepEqual([code, result["written"].finnhub], [0, { value: "secr…23", targets: ["sqlite", envFile] }]);
    assert.equal(readFileSync(envFile, "utf8"), "FINNHUB_API_KEY=secret-key-123\n");

    const config = (await h.cli("config")).result;
    assert.deepEqual(config["api_keys"], {
      alpha_vantage: { source: "none", value: null },
      finnhub: { source: "sqlite", value: "secr…23" },
    });
    assert.ok(!JSON.stringify(config).includes("secret-key-123"));
  });

  test("the environment wins over stored keys, and .env over nothing", async () => {
    await h.cli("init", "--finnhub", "stored-key");
    process.env["FINNHUB_API_KEY"] = "from-environment";
    assert.equal((await h.cli("config")).result["api_keys"].finnhub.source, "env");
    delete process.env["FINNHUB_API_KEY"];
    writeFileSync(join(h.home, ".env"), "FINNHUB_API_KEY=from-dotenv\n");
    assert.equal((await h.cli("config")).result["api_keys"].finnhub.value, "from…nv");
  });

  test("a broken config file is explained", async () => {
    const file = join(h.home, "config.json");
    for (const text of ["{", "[]"]) {
      writeFileSync(file, text);
      assert.equal((await h.cli("config")).result["code"], "BAD_CONFIG");
    }
  });
});

describe("the installed program", () => {
  const h = useHarness();
  const run = (...argv: string[]) => spawnSync(process.execPath, [BIN, ...argv], { encoding: "utf8" });

  test("prints clean JSON, exit codes, and nothing on stderr", () => {
    const ok = run("config");
    assert.deepEqual([ok.status, ok.stderr], [0, ""]);
    assert.equal(JSON.parse(ok.stdout).db, join(h.home, "stock_news.db"));
    const bad = run("quote");
    assert.deepEqual([bad.status, JSON.parse(bad.stdout).code], [1, "BAD_INPUT"]);
    assert.match(run("--version").stdout, /^\d+\.\d+\.\d+\n$/);
  });

  test("creates its data directory and default config", () => {
    process.env["FIN_ANALYSIS_HOME"] = join(h.home, "new", "home");
    assert.equal(run("config").status, 0);
    assert.ok(existsSync(join(h.home, "new", "home", "config.json")));
  });
});

describe("install-skill", () => {
  const h = useHarness();
  beforeEach(() => {
    process.env["HOME"] = process.env["USERPROFILE"] = h.home;
    assert.equal(homedir(), h.home);
    for (const key of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME", "OPENCODE_CONFIG_DIR", "PI_CODING_AGENT_DIR"]) {
      delete process.env[key];
    }
  });
  const folder = (agent: string) => join(h.home, agent, "skills", "fin-analysis");
  const shared = () => folder(".agents");
  const target = () => join(h.home, "skills", "fin-analysis", "SKILL.md");
  const install = (...argv: string[]) => h.cli("install-skill", "--dir", join(h.home, "skills"), ...argv);

  test("installs once", async () => {
    const { code, result } = await install();
    assert.deepEqual([code, result["action"], result["path"]], [0, "installed", target()]);
    assert.ok(readFileSync(target(), "utf8").startsWith("---\nname: fin-analysis\n"));
    assert.equal((await install()).result["action"], "unchanged");
  });

  test("a new version replaces an untouched copy", async () => {
    installSkill(join(h.home, "skills"), false, "old version");
    assert.equal((await install()).result["action"], "updated");
    assert.equal(readFileSync(target(), "utf8"), bundledSkill());
  });

  test("an edited copy is kept unless forced", async () => {
    await install();
    writeFileSync(target(), "my edits");
    const { code, result } = await install();
    assert.deepEqual([code, result["code"], readFileSync(target(), "utf8")], [1, "SKILL_MODIFIED", "my edits"]);
    assert.equal((await install("--force")).result["action"], "updated");
  });

  test("a link is replaced only when forced, and its target survives", async () => {
    const source = join(h.home, "elsewhere");
    mkdirSync(source);
    mkdirSync(join(h.home, "skills"));
    writeFileSync(join(source, "SKILL.md"), "original");
    const folder = join(h.home, "skills", "fin-analysis");
    symlinkSync(source, folder, "junction");
    assert.equal((await install()).result["code"], "SKILL_MODIFIED");
    assert.equal((await install("--force")).code, 0);
    assert.ok(!lstatSync(folder).isSymbolicLink());
    assert.equal(readFileSync(join(source, "SKILL.md"), "utf8"), "original");
  });

  test("a single shared install links detected agents and repairs missing links on rerun", async () => {
    const agents = [".claude", ".codex", ".cursor", ".gemini", ".config/opencode", ".pi/agent", ".qwen"];
    for (const agent of agents) mkdirSync(join(h.home, agent), { recursive: true });
    const { code, result } = await h.cli("install-skill");
    assert.deepEqual([code, result["action"], result["path"]], [0, "installed", join(shared(), "SKILL.md")]);
    assert.deepEqual(result["warnings"], []);
    assert.deepEqual(result["links"].sort(), agents.map(folder).sort());
    assert.ok(!lstatSync(shared()).isSymbolicLink());
    for (const agent of agents) {
      assert.ok(lstatSync(folder(agent)).isSymbolicLink());
      assert.equal(realpathSync(folder(agent)), realpathSync(shared()));
    }
    unlinkSync(folder(".cursor"));
    const again = (await h.cli("install-skill")).result;
    assert.deepEqual([again["action"], again["links"], again["warnings"]], ["unchanged", agents.map(folder), []]);
    assert.equal(realpathSync(folder(".cursor")), realpathSync(shared()));
  });

  test("agent overrides affect links only, absent agents are left alone", async () => {
    process.env["CLAUDE_CONFIG_DIR"] = join(h.home, "claude");
    process.env["CODEX_HOME"] = join(h.home, "codex");
    process.env["XDG_CONFIG_HOME"] = join(h.home, "xdg");
    mkdirSync(join(h.home, "xdg", "opencode"), { recursive: true });
    const { result } = await h.cli("install-skill");
    assert.equal(result["path"], join(shared(), "SKILL.md"));
    assert.deepEqual(result["links"], ["claude", "codex", "xdg/opencode"].map(folder));
    for (const agent of [".claude", ".codex", ".cursor", ".gemini", ".pi", ".qwen"]) {
      assert.ok(!existsSync(join(h.home, agent)));
    }
  });

  test("only intact managed copies become links, even with --force", async () => {
    for (const agent of [".claude", ".codex", ".cursor"]) installSkill(join(h.home, agent, "skills"), false, "old");
    writeFileSync(join(folder(".codex"), "SKILL.md"), "my edits");
    writeFileSync(join(folder(".cursor"), "extra"), "extra");
    mkdirSync(folder(".gemini"), { recursive: true });
    writeFileSync(join(folder(".gemini"), "SKILL.md"), "unmanaged");
    const { result } = await h.cli("install-skill", "--force");
    assert.deepEqual(result["links"], [folder(".claude")]);
    assert.equal(result["warnings"].length, 3);
    assert.equal(realpathSync(folder(".claude")), realpathSync(shared()));
    assert.equal(readFileSync(join(folder(".claude"), "SKILL.md"), "utf8"), bundledSkill());
    assert.equal(readFileSync(join(folder(".codex"), "SKILL.md"), "utf8"), "my edits");
    assert.equal(readFileSync(join(folder(".cursor"), "extra"), "utf8"), "extra");
    assert.equal(readFileSync(join(folder(".gemini"), "SKILL.md"), "utf8"), "unmanaged");
  });

  test("unrelated links and failed agent installs do not prevent other links", async () => {
    mkdirSync(join(h.home, ".claude", "skills"), { recursive: true });
    mkdirSync(join(h.home, "elsewhere"));
    symlinkSync(join(h.home, "elsewhere"), folder(".claude"), "junction");
    mkdirSync(join(h.home, ".codex"));
    writeFileSync(join(h.home, ".codex", "skills"), "keep me");
    mkdirSync(join(h.home, ".cursor"));
    const { result } = await h.cli("install-skill");
    assert.deepEqual(result["links"], [folder(".cursor")]);
    assert.equal(result["warnings"].length, 2);
    assert.equal(realpathSync(folder(".claude")), realpathSync(join(h.home, "elsewhere")));
    assert.equal(readFileSync(join(h.home, ".codex", "skills"), "utf8"), "keep me");
  });

  test("the agent skills directory may already point at the shared directory", async () => {
    mkdirSync(join(h.home, ".agents", "skills"), { recursive: true });
    mkdirSync(join(h.home, ".claude"));
    symlinkSync(join(h.home, ".agents", "skills"), join(h.home, ".claude", "skills"), "junction");
    const { result } = await h.cli("install-skill");
    assert.deepEqual([result["links"], result["warnings"]], [[], []]);
    assert.ok(!lstatSync(shared()).isSymbolicLink());
  });

  test("project and explicit installs do not manage any user links", async () => {
    mkdirSync(join(h.home, ".codex"));
    await install();
    const project = spawnSync(process.execPath, [BIN, "install-skill", "--project"], { cwd: h.home, encoding: "utf8" });
    assert.equal(project.status, 0);
    assert.equal(realpathSync(JSON.parse(project.stdout).path), realpathSync(join(folder(".claude"), "SKILL.md")));
    assert.ok(!existsSync(shared()));
    assert.ok(!existsSync(folder(".codex")));
  });

  test("the shared install never writes through a file symlink", { skip: process.platform === "win32" }, async () => {
    const original = join(h.home, "original");
    writeFileSync(original, "keep me");
    mkdirSync(shared(), { recursive: true });
    symlinkSync(original, join(shared(), "SKILL.md"));
    assert.equal((await h.cli("install-skill")).result["code"], "SKILL_MODIFIED");
    assert.equal((await h.cli("install-skill", "--force")).code, 0);
    assert.equal(readFileSync(original, "utf8"), "keep me");
    assert.equal(readFileSync(join(shared(), "SKILL.md"), "utf8"), bundledSkill());
  });

  test("an unwritable location is a clear error", async () => {
    writeFileSync(join(h.home, "file"), "");
    await assertCode("WRITE_FAILED", () => installSkill(join(h.home, "file")));
  });

  test("the skill mentions only real commands and options", () => {
    const uses = [...bundledSkill().matchAll(/`fin-analysis ([a-z-]+)([^`]*)`/g)];
    assert.ok(uses.length > 5);
    for (const [text, name, rest] of uses) {
      const command = COMMANDS[name!];
      assert.ok(command, text);
      for (const [, option] of rest!.matchAll(/--([a-z-]+)/g)) assert.ok(option! in (command.options ?? {}), text);
    }
  });
});
