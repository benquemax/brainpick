/** `brainpick integrate <target>`: meet agents where they live. Ports integrate.py.
 *
 * Every agent harness is registered as a self-contained module under `./harnesses/`
 * (claude-code, claude-desktop, opencode, dsh, antigravity); `agents-md` is the
 * harness-agnostic report + ritual target.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { stringify as stringifyYaml } from "yaml";

import { loadConfig } from "./config";
import { runCompile } from "./compile/pipeline";
import { REPORT_BEGIN_PREFIX, REPORT_END_MARKER } from "./compile/t1";
import type { SkillRecord, SkillsArtifact } from "./compile/skills";
import { findRepoRoot } from "./detect";
import { getHarness, HARNESSES, skillDestinationOf, type HarnessAdapter } from "./harnesses";
import { brainpickCommand, packageProjectDir, Voice, type Print } from "./scaffold";
import { PACKAGE_ROOT } from "./version";

export const TARGETS: readonly string[] = [...Object.keys(HARNESSES), "agents-md"];
export type Target = string;

const HENXELS_BEGIN = "<!-- henxels:begin -->";

// harness -> where its Agent Skill lands, relative to the repo root
export const SKILL_DESTINATIONS: Record<string, string> = Object.fromEntries(
  Object.values(HARNESSES)
    .map((adapter) => [adapter.name, skillDestinationOf(adapter)] as const)
    .filter((entry): entry is [string, string] => entry[1] !== null),
);

const MINIMAL_AGENTS = "# AGENTS.md\n\nWorking notes for agents in this repository.\n";
export const REPORT_PLACEHOLDER =
  `${REPORT_BEGIN_PREFIX}pending) -->\n` +
  "_brainpick fills this block on the next `brainpick compile`._\n" +
  REPORT_END_MARKER;

export const RITUAL_VERSION = 3;
export const RITUAL_BEGIN_PREFIX = "<!-- brainpick:begin ritual (v";
export const RITUAL_END_MARKER = "<!-- brainpick:end ritual -->";
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const RITUAL_BLOCK = new RegExp(escapeRe(RITUAL_BEGIN_PREFIX) + "(\\d+)\\) -->\\n[\\s\\S]*?" + escapeRe(RITUAL_END_MARKER));

/** The shipped Agent Skill: the package copy first (installed tarballs), then the
 * repo-root canonical (dev checkout). */
export function skillPath(): string {
  const packaged = resolve(PACKAGE_ROOT, "skill", "SKILL.md");
  try {
    if (statSync(packaged).isFile()) return packaged;
  } catch {
    /* installed without the shipped copy — fall through to the repo canonical */
  }
  return resolve(PACKAGE_ROOT, "..", "..", "integrations", "skill", "SKILL.md");
}

export function skillText(): string {
  return readFileSync(skillPath(), "utf8");
}

/** The shipped ritual text: the package copy first, then the repo-root canonical. */
export function ritualPath(): string {
  const packaged = resolve(PACKAGE_ROOT, "ritual", "RITUAL.md");
  try {
    if (statSync(packaged).isFile()) return packaged;
  } catch {
    /* installed without the shipped copy — fall through to the repo canonical */
  }
  return resolve(PACKAGE_ROOT, "..", "..", "integrations", "ritual", "RITUAL.md");
}

/** The fenced block exactly as it lands in AGENTS.md (conformance class `ritual`). */
export function renderRitualBlock(): string {
  const body = readFileSync(ritualPath(), "utf8").replace(/^\n+|\n+$/g, "");
  return `${RITUAL_BEGIN_PREFIX}${RITUAL_VERSION}) -->\n${body}\n${RITUAL_END_MARKER}\n`;
}

/** The version of the ritual block `text` carries, or null when it has none. */
export function ritualVersionIn(text: string): number | null {
  const m = RITUAL_BLOCK.exec(text);
  return m ? Number(m[1]) : null;
}

/** Install (or refresh) the ritual block: directly below the report block when
 * there is one, else where the report would go (above henxels, else at the end). */
export function installRitual(text: string): string {
  const block = renderRitualBlock().replace(/\n+$/, "");
  const m = RITUAL_BLOCK.exec(text);
  if (m) {
    if (Number(m[1]) >= RITUAL_VERSION) return text;
    return text.slice(0, m.index) + block + text.slice(m.index + m[0].length);
  }
  const end = text.indexOf(REPORT_END_MARKER);
  if (end !== -1) {
    const after = end + REPORT_END_MARKER.length;
    const rest = text.slice(after);
    return text.slice(0, after) + "\n\n" + block + (rest.replace(/^\n+|\n+$/g, "") ? "\n" + rest : "\n");
  }
  const idx = text.indexOf(HENXELS_BEGIN);
  if (idx !== -1) {
    return text.slice(0, idx).replace(/\n+$/, "") + "\n\n" + block + "\n\n" + text.slice(idx);
  }
  return text.replace(/\n+$/, "") + "\n\n" + block + "\n";
}

function installRitualInto(voice: Voice, repo: string, dryRun: boolean, create: boolean): string | null {
  const agents = join(repo, "AGENTS.md");
  let text: string;
  if (!existsSync(agents)) {
    if (!create) {
      voice.line("○", `ritual: no AGENTS.md at ${repo} — run \`brainpick integrate agents-md\` to create one`);
      return null;
    }
    text = MINIMAL_AGENTS;
  } else {
    text = readFileSync(agents, "utf8");
  }
  const have = ritualVersionIn(text);
  if (dryRun) {
    if (have === null) voice.step(`• install the brain ritual block (v${RITUAL_VERSION}) in ${agents}`);
    else if (have < RITUAL_VERSION) voice.step(`• refresh the brain ritual block v${have} → v${RITUAL_VERSION} in ${agents}`);
    return null;
  }
  const out = installRitual(text);
  if (have === null) voice.line("✓", `ritual: installed (v${RITUAL_VERSION}) in ${agents} — pull first, push last`);
  else if (have < RITUAL_VERSION) voice.line("✓", `ritual: refreshed v${have} → v${RITUAL_VERSION} in ${agents}`);
  else voice.line("○", `ritual: already current (v${RITUAL_VERSION}) in ${agents}`);
  return out;
}

function ritualForHarness(voice: Voice, repo: string, dryRun: boolean): void {
  const out = installRitualInto(voice, repo, dryRun, false);
  if (out !== null) writeFileSync(join(repo, "AGENTS.md"), out, "utf8");
}

const STUB_TEMPLATE = `---
{frontmatter}
---

# {title}

This skill lives in the brain at \`{path}\`. Read it there before acting —
\`brain_read {path}\` (MCP) or \`brainpick read {path}\` (CLI) — the brain
copy is canonical and carries its prerequisites and tools.

- Prerequisites: {prerequisites}
- Tools: {tools}
`;

function stemOf(path: string): string {
  return path.split("/").pop()!.replace(/\.md$/, "");
}

const STUB_MARK = "This skill lives in the brain at";

export function renderSkillStub(skill: SkillRecord): string {
  const description = (skill.description ?? "").split(/[\s\u0085\u001c-\u001f]+/).filter(Boolean).join(" ") || skill.title;
  const frontmatter = stringifyYaml({ name: stemOf(skill.path), description }, { lineWidth: 0, version: "1.1" }).trimEnd();
  const fill: Record<string, string> = {
    frontmatter,
    title: skill.title,
    path: skill.path,
    prerequisites: skill.depends_on.join(", ") || "none",
    tools: skill.tools.join(", ") || "none",
  };
  return STUB_TEMPLATE.replace(/\{(\w+)\}/g, (_m, key: string) => fill[key] ?? "");
}

export function exportedSkillStubs(root: string): SkillRecord[] {
  try {
    const data = JSON.parse(readFileSync(join(root, ".brainpick", "t1", "skills.json"), "utf8")) as SkillsArtifact;
    return (data.skills ?? []).filter((s) => (s.export ?? []).includes("agent-skill"));
  } catch {
    return [];
  }
}

const BRAINPICK_SKILL_PREFIX = "---\nname: brainpick\n";
const EPHEMERAL_CACHE_MARKERS = ["uv/archive-v0", "_npx", "npm-cache"];

function looksEphemeral(path: string): boolean {
  const posix = path.replace(/\\/g, "/");
  return EPHEMERAL_CACHE_MARKERS.some((marker) => posix.includes(marker));
}

function lstatOrNull(p: string) {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
}

function writeStubs(voice: Voice, root: string, skillsDir: string, dryRun: boolean): void {
  const bundle = resolve(root, loadConfig(root).bundle.root);
  for (const skill of exportedSkillStubs(bundle)) {
    const name = stemOf(skill.path);
    if (name === "brainpick") {
      voice.line("!", `exported skill ${skill.path} skipped — its stub would shadow the brainpick skill; rename the doc`);
      continue;
    }
    const dest = join(skillsDir, name, "SKILL.md");
    if (dryRun) {
      voice.step(`• write the exported skill stub ${dest}`);
      continue;
    }
    const st = lstatOrNull(dest);
    if (st?.isSymbolicLink()) {
      voice.line("!", `exported skill ${skill.path} skipped — ${dest} is a symlink (not managed by brainpick); delete it to let brainpick manage it`);
      continue;
    }
    if (st?.isDirectory()) {
      voice.line("!", `exported skill ${skill.path} skipped — ${dest} is a directory; delete it to let brainpick manage it`);
      continue;
    }
    const existed = Boolean(st?.isFile());
    if (existed && !readFileSync(dest, "utf8").includes(STUB_MARK)) {
      voice.line("!", `exported skill ${skill.path} skipped — ${dest} was not written by brainpick; delete it to let brainpick manage it`);
      continue;
    }
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, renderSkillStub(skill), "utf8");
    voice.line("✓", `exported skill: ${existed ? "updated" : "wrote"} ${dest} → ${skill.path}`);
  }
}

function installSkill(
  voice: Voice,
  skillsDir: string,
  dryRun: boolean,
  symlink: boolean,
): [string, "ok" | "skipped" | "error"] {
  const dest = join(skillsDir, "brainpick", "SKILL.md");
  const st = lstatOrNull(dest);
  const isLink = Boolean(st?.isSymbolicLink());
  const isDir = Boolean(st?.isDirectory());
  const isFile = Boolean(st?.isFile());
  const existed = isLink || isFile;

  if (isDir) {
    voice.line("✗", `skill: ${dest} is a directory — remove it before integrating`);
    return [dest, "error"];
  }

  if (isFile) {
    let existingText = "";
    try {
      existingText = readFileSync(dest, "utf8");
    } catch {
      existingText = "";
    }
    if (!existingText.replace(/\r\n/g, "\n").startsWith(BRAINPICK_SKILL_PREFIX)) {
      voice.line("!", `skill: skipped ${dest} — not written by brainpick; delete it to let brainpick manage it`);
      return [dest, "skipped"];
    }
  }

  if (symlink) {
    const src = skillPath();
    if (looksEphemeral(src)) {
      voice.line(
        "!",
        `skill: ${src} looks like an ephemeral package cache — the symlink may break when the cache is evicted (re-run without --link to copy)`,
      );
    }
    if (dryRun) {
      voice.line("✓", `skill: would link ${dest}`);
      return [dest, "ok"];
    }
    try {
      mkdirSync(dirname(dest), { recursive: true });
      if (existed) unlinkSync(dest);
      symlinkSync(src, dest, "file");
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      voice.line(
        "✗",
        `skill: could not create symlink ${dest} → ${src} (${msg}) — re-run without --link to copy, or enable Developer Mode on Windows`,
      );
      return [dest, "error"];
    }
    voice.line("✓", `skill: ${existed ? "relinked" : "linked"} ${dest}`);
    return [dest, "ok"];
  }

  if (dryRun) {
    voice.line("✓", `skill: would write ${dest}`);
    return [dest, "ok"];
  }
  mkdirSync(dirname(dest), { recursive: true });
  if (isLink) unlinkSync(dest);
  writeFileSync(dest, skillText(), "utf8");
  voice.line("✓", `skill: ${existed ? "updated" : "wrote"} ${dest}`);
  return [dest, "ok"];
}

export function insertReportMarkers(text: string): string {
  if (text.includes(REPORT_BEGIN_PREFIX)) return text;
  const idx = text.indexOf(HENXELS_BEGIN);
  if (idx !== -1) {
    return text.slice(0, idx).replace(/\n+$/, "") + "\n\n" + REPORT_PLACEHOLDER + "\n\n" + text.slice(idx);
  }
  return text.replace(/\n+$/, "") + "\n\n" + REPORT_PLACEHOLDER + "\n";
}

function integrateHarness(
  adapter: HarnessAdapter,
  voice: Voice,
  root: string,
  repo: string,
  dryRun: boolean,
  override: string | undefined,
  symlink: boolean,
): number {
  const skillsDir = override ?? (adapter.defaultSkillsDir ? join(repo, adapter.defaultSkillsDir) : undefined);
  if (symlink && skillsDir === undefined) {
    voice.line("!", `--link has no effect for ${adapter.name} without --target DIR`);
  }
  if (skillsDir !== undefined) {
    const [, status] = installSkill(voice, skillsDir, dryRun, symlink);
    if (status === "error") return 1;
    writeStubs(voice, root, skillsDir, dryRun);
  }
  ritualForHarness(voice, repo, dryRun);
  if (dryRun) {
    voice.step(`• ${adapter.dryRunSummary}`);
    return 0;
  }
  voice.raw();
  voice.raw(adapter.renderInstructions(root, brainpickCommand(), packageProjectDir() !== null));
  return 0;
}

async function integrateAgentsMd(voice: Voice, root: string, repo: string, dryRun: boolean): Promise<number> {
  const agents = join(repo, "AGENTS.md");
  const existed = existsSync(agents);
  const hasMarkers = existed && readFileSync(agents, "utf8").includes(REPORT_BEGIN_PREFIX);

  if (dryRun) {
    if (!existed) voice.step(`• create a minimal ${agents}`);
    if (!hasMarkers) voice.step(`• install the brain-report markers in ${agents}`);
    installRitualInto(voice, repo, true, true);
    voice.step(`• compile ${root} so the report block fills`);
    return 0;
  }

  let text = existed ? readFileSync(agents, "utf8") : MINIMAL_AGENTS;
  if (!existed) voice.line("✓", `AGENTS.md: created ${agents}`);
  if (!text.includes(REPORT_BEGIN_PREFIX)) {
    text = insertReportMarkers(text);
    voice.line("✓", `report: markers installed in ${agents}`);
  } else {
    voice.line("○", `report: markers already in ${agents}`);
  }
  writeFileSync(agents, text, "utf8");
  const ritual = installRitualInto(voice, repo, false, true);
  if (ritual !== null) writeFileSync(agents, ritual, "utf8");

  const result = await runCompile(root);
  voice.line("✓", `compiled: the report block is filled (seq ${result.seq})`);
  voice.step(`read it back: sed -n '/brainpick:begin report/,/brainpick:end report/p' ${agents}`);
  return 0;
}

export interface IntegrateOptions {
  dryRun?: boolean;
  /** CLI `--target`: the skills dir `<name>/SKILL.md` lands in for harness targets. */
  skillsDir?: string;
  /** CLI `--link`: symlink SKILL.md to the canonical skill instead of copying. */
  symlink?: boolean;
  env?: NodeJS.ProcessEnv;
  print?: Print;
}

export async function runIntegrate(target: string, root: string, options: IntegrateOptions = {}): Promise<number> {
  const print = options.print ?? ((line: string) => console.log(line));
  if (!TARGETS.includes(target)) {
    print(`unknown target '${target}'; choose from ${TARGETS.join(", ")}`);
    return 1;
  }
  if ((options.skillsDir || options.symlink) && target === "agents-md") {
    print("--target/--link do not apply to agents-md (agents-md writes no skills)");
    return 1;
  }
  const voice = new Voice(options.env ?? process.env, print);
  voice.banner();
  const override = options.skillsDir ? resolve(options.skillsDir.replace(/^~(?=\/|$)/, homedir())) : undefined;
  const resolved = resolve(root);
  let isDir = false;
  try {
    isDir = statSync(resolved).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    voice.line("✗", `${resolved} is not a directory`);
    return 1;
  }
  const repo = findRepoRoot(resolved) ?? resolved;
  voice.line("○", `repo root: ${repo}` + (repo !== resolved ? "" : " (the bundle is its own repo)"));
  if (options.dryRun) {
    voice.raw();
    voice.raw(`dry run — nothing written. integrate ${target} would:`);
  }

  const adapter = getHarness(target);
  if (adapter !== undefined) {
    return integrateHarness(adapter, voice, resolved, repo, Boolean(options.dryRun), override, Boolean(options.symlink));
  }
  return integrateAgentsMd(voice, resolved, repo, Boolean(options.dryRun));
}
