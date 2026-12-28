/** Install the agent skill that ships with this package. */

import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { FinAnalysisError } from "./errors.js";
import type { Json } from "./json.js";
import { expandHome } from "./paths.js";

const NAME = "fin-analysis";
/** Hash of the file as installed, to tell an outdated copy from one the user edited. */
const MARKER = ".installed-sha256";

export const userSkillsDir = () =>
  join(process.env["CLAUDE_CONFIG_DIR"] ? expandHome(process.env["CLAUDE_CONFIG_DIR"]) : join(homedir(), ".claude"), "skills");
export const projectSkillsDir = () => resolve(".claude", "skills");

// This file runs from build/src, two levels below the package root.
export const bundledSkill = () => readFileSync(new URL(`../../skills/${NAME}/SKILL.md`, import.meta.url), "utf8");

/** Install or update the skill, leaving copies the user changed alone unless forced. */
export function installSkill(skillsDir: string, force = false, content = bundledSkill()): Json {
  const folder = join(expandHome(skillsDir), NAME);
  try {
    return { ok: true, action: install(folder, content, force), path: join(folder, "SKILL.md") };
  } catch (error) {
    if (error instanceof FinAnalysisError) throw error;
    const reason = (error as NodeJS.ErrnoException).code ?? (error as Error).message;
    throw new FinAnalysisError(`Could not install the skill in ${folder}: ${reason}`, "WRITE_FAILED");
  }
}

function install(folder: string, content: string, force: boolean): "installed" | "updated" | "unchanged" {
  const target = join(folder, "SKILL.md");
  const marker = join(folder, MARKER);
  if (lstatSync(folder, { throwIfNoEntry: false })?.isSymbolicLink()) {
    if (!force) throw modified(folder, "is a link");
    unlinkSync(folder); // removes the link only
  }

  const current = existsSync(target) ? readFileSync(target, "utf8") : null;
  const recorded = existsSync(marker) ? readFileSync(marker, "utf8").trim() : null;
  if (current !== null && current !== content && !force && hash(current) !== recorded) {
    throw modified(target, "was changed after it was installed");
  }
  mkdirSync(folder, { recursive: true });
  writeFileSync(target, content);
  writeFileSync(marker, `${hash(content)}\n`);
  return current === null ? "installed" : current === content ? "unchanged" : "updated";
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

const modified = (path: string, reason: string) =>
  new FinAnalysisError(`${path} ${reason}. Use --force to replace it.`, "SKILL_MODIFIED");
