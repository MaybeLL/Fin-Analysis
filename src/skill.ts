/** Install the agent skill that ships with this package. */

import { createHash } from "node:crypto";
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync,
  renameSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { FinAnalysisError } from "./errors.js";
import type { Json } from "./json.js";
import { expandHome } from "./paths.js";

const NAME = "fin-analysis";
/** Hash of the file as installed, to tell an outdated copy from one the user edited. */
const MARKER = ".installed-sha256";

export const userSkillsDir = () => join(homedir(), ".agents", "skills");
export const projectSkillsDir = () => resolve(".claude", "skills");

// This file runs from build/src, two levels below the package root.
export const bundledSkill = () => readFileSync(new URL(`../../skills/${NAME}/SKILL.md`, import.meta.url), "utf8");

/** Only the default user install manages links. Explicit destinations are self-contained. */
export function installSkill(skillsDir?: string, force = false, content = bundledSkill()): Json {
  const folder = join(expandHome(skillsDir ?? userSkillsDir()), NAME);
  try {
    const action = install(folder, content, force);
    const result = { ok: true, action, path: join(folder, "SKILL.md") };
    return skillsDir === undefined ? { ...result, ...linkAgents(folder) } : result;
  } catch (error) {
    if (error instanceof FinAnalysisError) throw error;
    throw new FinAnalysisError(`Could not install the skill in ${folder}: ${reason(error)}`, "WRITE_FAILED");
  }
}

function install(folder: string, content: string, force: boolean): "installed" | "updated" | "unchanged" {
  const target = join(folder, "SKILL.md");
  const marker = join(folder, MARKER);
  for (const path of [folder, target, marker]) {
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
      if (!force) throw modified(path, "is a link");
      unlinkSync(path); // removes the link only
    }
  }

  const current = existsSync(target) ? readFileSync(target, "utf8") : null;
  const recorded = existsSync(marker) ? readFileSync(marker, "utf8").trim() : null;
  if (current !== null && current !== content && !force && hash(current) !== recorded) {
    throw modified(target, "was changed after it was installed");
  }
  mkdirSync(folder, { recursive: true });
  if (current !== content) writeFileSync(target, content);
  const digest = hash(content);
  if (recorded !== digest) writeFileSync(marker, `${digest}\n`);
  return current === null ? "installed" : current === content ? "unchanged" : "updated";
}

/** Avoid creating configuration trees for agents the user hasn't installed. */
function agentRoots(): Set<string> {
  const home = homedir();
  const env = process.env;
  const config = env["XDG_CONFIG_HOME"] ? expandHome(env["XDG_CONFIG_HOME"]) : join(home, ".config");
  const roots = new Set<string>();
  function add(path: string, override?: string) {
    if (override) roots.add(expandHome(override));
    else if (existsSync(path)) roots.add(path);
  }
  add(join(home, ".claude"), env["CLAUDE_CONFIG_DIR"]);
  add(join(home, ".codex"), env["CODEX_HOME"]);
  add(join(home, ".cursor"));
  add(join(home, ".gemini"));
  add(join(config, "opencode"), env["OPENCODE_CONFIG_DIR"]);
  add(join(home, ".pi", "agent"), env["PI_CODING_AGENT_DIR"]);
  add(join(home, ".qwen"));
  return roots;
}

function linkAgents(folder: string) {
  const links: string[] = [];
  const warnings: string[] = [];
  const shared = realpathSync(folder);
  for (const root of agentRoots()) {
    const dest = join(root, "skills", NAME);
    try {
      const entry = lstatSync(dest, { throwIfNoEntry: false });
      if (!entry) {
        mkdirSync(dirname(dest), { recursive: true });
        link(shared, dest);
      } else if (existsSync(dest) && realpathSync(dest) === shared) {
        // The whole skills directory may itself be shared.
        if (!entry.isSymbolicLink()) continue;
      } else if (entry.isDirectory() && isManagedCopy(dest)) {
        replaceCopy(dest, shared);
      } else {
        warnings.push(`Kept conflicting entry at ${dest}. Move it aside and rerun install-skill to link it.`);
        continue;
      }
      links.push(dest);
    } catch (error) {
      warnings.push(`Could not link ${dest}: ${reason(error)}`);
    }
  }
  return { links, warnings };
}

// Windows junctions work without administrator privileges or Developer Mode.
function link(shared: string, dest: string) {
  symlinkSync(shared, dest, process.platform === "win32" ? "junction" : "dir");
}

/** Only migrate an intact copy created by an earlier install, with no extra files. */
function isManagedCopy(folder: string): boolean {
  const entries = readdirSync(folder, { withFileTypes: true });
  if (entries.length !== 2 || !entries.every(e => e.isFile() && (e.name === "SKILL.md" || e.name === MARKER))) return false;
  return hash(readFileSync(join(folder, "SKILL.md"), "utf8")) === readFileSync(join(folder, MARKER), "utf8").trim();
}

function replaceCopy(dest: string, shared: string) {
  const temp = mkdtempSync(join(dirname(dest), ".fin-analysis-"));
  const backup = join(temp, "previous");
  try {
    renameSync(dest, backup);
    try {
      link(shared, dest);
    } catch (error) {
      renameSync(backup, dest);
      throw error;
    }
    unlinkSync(join(backup, "SKILL.md"));
    unlinkSync(join(backup, MARKER));
    rmdirSync(backup);
  } finally {
    rmdirSync(temp);
  }
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const reason = (error: unknown) => (error as NodeJS.ErrnoException).code ?? (error as Error).message;

const modified = (path: string, reason: string) =>
  new FinAnalysisError(`${path} ${reason}. Use --force to replace it.`, "SKILL_MODIFIED");
