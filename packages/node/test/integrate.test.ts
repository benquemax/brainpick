/** `brainpick integrate` (skill, MCP snippets, the AGENTS.md report) and the
 * compile-side report fill. Twin of packages/python/tests/test_integrate.py. */
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import { parse as parseYaml } from "yaml";

import { runCompile } from "../src/compile/pipeline";
import { REPORT_BEGIN_PREFIX, REPORT_END_MARKER } from "../src/compile/t1";
import {
  exportedSkillStubs,
  installRitual,
  renderRitualBlock,
  renderSkillStub,
  REPORT_PLACEHOLDER,
  RITUAL_BEGIN_PREFIX,
  RITUAL_END_MARKER,
  RITUAL_VERSION,
  ritualPath,
  runIntegrate,
  SKILL_DESTINATIONS,
  skillPath,
  skillText,
} from "../src/integrate";
import { cleanup, FIXTURE_BUNDLES, REPO_ROOT, tempDir } from "./helpers";

afterEach(cleanup);

const CANONICAL = join(REPO_ROOT, "integrations", "skill", "SKILL.md");

/** A git repo whose bundle is the kotiaurinko fixture in a subdirectory. */
function gitRepoWithBundle(): { repo: string; bundle: string } {
  const repo = join(tempDir(), "repo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  const bundle = join(repo, "wiki");
  cpSync(join(FIXTURE_BUNDLES, "kotiaurinko"), bundle, { recursive: true });
  return { repo, bundle };
}

const silent = { print: () => {} };

describe("Agent Skill parity", () => {
  test("the shipped skill is byte-identical to the repo-root canonical", () => {
    expect(readFileSync(skillPath(), "utf8")).toBe(readFileSync(CANONICAL, "utf8"));
    expect(skillText().startsWith("---\nname: brainpick\n")).toBe(true);
    expect(skillText().split("---")[1]).toContain("description:");
  });
});

describe("integrate claude-code / opencode", () => {
  test("claude-code writes the skill and prints snippets", async () => {
    const { repo, bundle } = gitRepoWithBundle();
    const lines: string[] = [];
    expect(await runIntegrate("claude-code", bundle, { print: (l) => lines.push(l) })).toBe(0);
    expect(readFileSync(join(repo, SKILL_DESTINATIONS["claude-code"]), "utf8")).toBe(
      readFileSync(CANONICAL, "utf8"),
    );
    const out = lines.join("\n");
    expect(out).toContain("PreToolUse");
    expect(out).toContain("Grep|Glob");
    expect(out).toContain("claude mcp add brainpick");
  });

  test("opencode writes the skill under its convention", async () => {
    const { repo, bundle } = gitRepoWithBundle();
    const lines: string[] = [];
    expect(await runIntegrate("opencode", bundle, { print: (l) => lines.push(l) })).toBe(0);
    expect(existsSync(join(repo, SKILL_DESTINATIONS["opencode"]))).toBe(true);
    expect(lines.join("\n").toLowerCase()).toContain("opencode");
  });

  test("dry-run is inert", async () => {
    const { repo, bundle } = gitRepoWithBundle();
    await runIntegrate("claude-code", bundle, { dryRun: true, ...silent });
    expect(existsSync(join(repo, ".claude"))).toBe(false);
    await runIntegrate("agents-md", bundle, { dryRun: true, ...silent });
    expect(existsSync(join(repo, "AGENTS.md"))).toBe(false);
  });
});

describe("integrate agents-md", () => {
  test("creates markers and fills the block", async () => {
    const { repo, bundle } = gitRepoWithBundle();
    expect(await runIntegrate("agents-md", bundle, silent)).toBe(0);
    const text = readFileSync(join(repo, "AGENTS.md"), "utf8");
    expect(text).toContain(REPORT_BEGIN_PREFIX);
    expect(text).toContain(REPORT_END_MARKER);
    expect(text).toContain("Consult the brain BEFORE grepping");
    expect(text).toContain("- Counts: 10 docs · 20 links · 8 tags · 1 orphans · 1 ghosts");
    expect(text).toContain("Bundle root: wiki");
  });

  test("places the report above the henxels block", async () => {
    const { repo, bundle } = gitRepoWithBundle();
    const agents = join(repo, "AGENTS.md");
    writeFileSync(agents, "# AGENTS.md\n\nIntro.\n\n<!-- henxels:begin -->\ncontract\n<!-- henxels:end -->\n", "utf8");
    await runIntegrate("agents-md", bundle, silent);
    const text = readFileSync(agents, "utf8");
    expect(text.indexOf(REPORT_BEGIN_PREFIX)).toBeLessThan(text.indexOf("<!-- henxels:begin -->"));
    expect(text).toContain("Intro.");
    expect(text).toContain("contract");
  });
});

describe("the compile-side fill (spec/20 mechanics)", () => {
  test("compile fills a marked repo AGENTS.md, preserving its surroundings", async () => {
    const { repo, bundle } = gitRepoWithBundle();
    const agents = join(repo, "AGENTS.md");
    writeFileSync(
      agents,
      `top matter\n\n${REPORT_BEGIN_PREFIX}old) -->\nplaceholder\n${REPORT_END_MARKER}\nbottom matter\n`,
      "utf8",
    );
    await runCompile(bundle);
    const text = readFileSync(agents, "utf8");
    expect(text).not.toContain("placeholder");
    expect(text).toContain("- Counts: 10 docs");
    expect(text.startsWith("top matter\n")).toBe(true);
    expect(text.trimEnd().endsWith("bottom matter")).toBe(true);
  });

  test("compile never creates AGENTS.md", async () => {
    const { repo, bundle } = gitRepoWithBundle();
    await runCompile(bundle);
    expect(existsSync(join(repo, "AGENTS.md"))).toBe(false);
    expect(existsSync(join(bundle, "AGENTS.md"))).toBe(false);
  });

  test("the report fill is idempotent", async () => {
    const { repo, bundle } = gitRepoWithBundle();
    const agents = join(repo, "AGENTS.md");
    writeFileSync(agents, `x\n\n${REPORT_BEGIN_PREFIX}p) -->\n_\n${REPORT_END_MARKER}\n`, "utf8");
    await runCompile(bundle);
    const first = readFileSync(agents);
    await runCompile(bundle);
    expect(readFileSync(agents).equals(first)).toBe(true);
  });

  test("compile never claims another bundle's report", async () => {
    // spec/20: the report's `Bundle root:` line is an ownership claim. A scratch
    // bundle compiled elsewhere in the same repo must leave the repo's block alone.
    const { repo, bundle } = gitRepoWithBundle();
    const agents = join(repo, "AGENTS.md");
    writeFileSync(agents, `x\n\n${REPORT_BEGIN_PREFIX}p) -->\n_\n${REPORT_END_MARKER}\n`, "utf8");
    await runCompile(bundle);
    const claimed = readFileSync(agents);
    expect(claimed.toString("utf8")).toContain("- Bundle root: wiki\n");

    const scratch = join(repo, "_temp", "scratch");
    cpSync(join(FIXTURE_BUNDLES, "kotiaivot"), scratch, { recursive: true });
    const warned: string[] = [];
    const spy = vi.spyOn(console, "warn").mockImplementation((m: unknown) => void warned.push(String(m)));
    try {
      await runCompile(scratch);
    } finally {
      spy.mockRestore();
    }
    expect(readFileSync(agents).equals(claimed)).toBe(true);
    expect(warned.some((m) => m.includes("_temp/scratch") && m.includes("wiki") && m.includes("AGENTS.md"))).toBe(true);

    await runCompile(bundle); // the owner still refreshes it
    expect(readFileSync(agents).equals(claimed)).toBe(true);
  });

  test("compile refreshes a report whose bundle is its own repo", async () => {
    const repo = join(tempDir(), "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    cpSync(join(FIXTURE_BUNDLES, "kotiaurinko"), repo, { recursive: true });
    const agents = join(repo, "AGENTS.md");
    writeFileSync(agents, `${REPORT_BEGIN_PREFIX}p) -->\n_\n${REPORT_END_MARKER}\n`, "utf8");
    await runCompile(repo);
    expect(readFileSync(agents, "utf8")).toContain("- Bundle root: .\n");
    const first = readFileSync(agents);
    await runCompile(repo);
    expect(readFileSync(agents).equals(first)).toBe(true);
  });
});

// -- exported skills: pointer stubs beside the brainpick skill (spec/85) ---------

/** A git repo whose bundle is the kotiaivot brain (one skill exports itself). */
function gitRepoWithBrain(): { repo: string; bundle: string } {
  const repo = join(tempDir(), "repo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  const bundle = join(repo, "brain");
  cpSync(join(FIXTURE_BUNDLES, "kotiaivot"), bundle, { recursive: true });
  return { repo, bundle };
}

describe("exported skills", () => {
  test("the stub is a pointer, not a copy", () => {
    const stub = renderSkillStub({
      depends_on: ["skills/veden-keitto.md"],
      description: "Use when brewing.",
      export: ["agent-skill"],
      path: "skills/kahvin-keitto.md",
      title: "Kahvin keitto",
      tools: ["tools/keita"],
    });
    expect(stub.startsWith("---\nname: kahvin-keitto\ndescription: Use when brewing.\n---\n")).toBe(true);
    expect(stub).toContain("# Kahvin keitto");
    expect(stub).toContain("`brain_read skills/kahvin-keitto.md`");
    expect(stub).toContain("- Prerequisites: skills/veden-keitto.md");
    expect(stub).toContain("- Tools: tools/keita");
    const bare = renderSkillStub({
      depends_on: [], description: null, export: ["agent-skill"], path: "skills/x.md", title: "X", tools: [],
    });
    expect(bare).toContain("description: X\n");
    expect(bare).toContain("- Prerequisites: none");
    expect(bare).toContain("- Tools: none");
  });

  test("stubs come from skills.json in path order", async () => {
    const { bundle } = gitRepoWithBrain();
    await runCompile(bundle);
    expect(exportedSkillStubs(bundle).map((s) => s.path)).toEqual(["skills/kahvin-keitto.md"]);
  });

  test.each(["claude-code", "opencode"] as const)("%s writes a stub per exported skill", async (target) => {
    const { repo, bundle } = gitRepoWithBrain();
    await runCompile(bundle);
    const lines: string[] = [];
    expect(await runIntegrate(target, bundle, { print: (l) => lines.push(l) })).toBe(0);
    const skillsDir = join(repo, SKILL_DESTINATIONS[target], "..", "..");
    const stub = join(skillsDir, "kahvin-keitto", "SKILL.md");
    expect(existsSync(stub)).toBe(true);
    expect(readFileSync(stub, "utf8")).toContain("This skill lives in the brain at `skills/kahvin-keitto.md`");
    expect(existsSync(join(skillsDir, "veden-keitto"))).toBe(false);
    expect(lines.join("\n")).toContain("exported skill");
  });

  test("a stub that would shadow brainpick is skipped", async () => {
    const { repo, bundle } = gitRepoWithBrain();
    writeFileSync(
      join(bundle, "skills", "brainpick.md"),
      "---\ntype: skill\ntitle: Brainpick\nexport: agent-skill\n---\n# Brainpick\n\n[Kahvin keitto](kahvin-keitto.md)\n",
    );
    await runCompile(bundle);
    const lines: string[] = [];
    expect(await runIntegrate("claude-code", bundle, { print: (l) => lines.push(l) })).toBe(0);
    expect(readFileSync(join(repo, SKILL_DESTINATIONS["claude-code"]), "utf8")).toBe(readFileSync(CANONICAL, "utf8"));
    expect(lines.join("\n")).toContain("shadow");
  });

  test("dry-run names the stubs without writing", async () => {
    const { repo, bundle } = gitRepoWithBrain();
    await runCompile(bundle);
    const lines: string[] = [];
    expect(await runIntegrate("claude-code", bundle, { dryRun: true, print: (l) => lines.push(l) })).toBe(0);
    expect(existsSync(join(repo, ".claude"))).toBe(false);
    expect(lines.join("\n")).toContain("kahvin-keitto");
  });
});

describe("the brain ritual block (spec/20)", () => {
  const CANONICAL_RITUAL = join(REPO_ROOT, "integrations", "ritual", "RITUAL.md");

  test("the shipped ritual is byte-identical to the canonical and renders as the golden", () => {
    expect(readFileSync(ritualPath(), "utf8")).toBe(readFileSync(CANONICAL_RITUAL, "utf8"));
    const block = renderRitualBlock();
    expect(block.startsWith(`${RITUAL_BEGIN_PREFIX}${RITUAL_VERSION}) -->\n`)).toBe(true);
    expect(block.endsWith(RITUAL_END_MARKER + "\n")).toBe(true);
    expect(block).toContain("git pull --ff-only");
    expect(block).toContain("git push");
    const golden = join(REPO_ROOT, "spec", "fixtures", "expected", "ritual-block.md");
    expect(block).toBe(readFileSync(golden, "utf8"));
  });

  test("v2 compiles from the config root and replaces the v1 advice in place", () => {
    // v1 said `--root <bundle>`; on a repo-root config with [bundle] root that
    // compiled with defaults (spec/80). v2 says `--root .` from the repo root.
    expect(RITUAL_VERSION).toBeGreaterThanOrEqual(2);
    const block = renderRitualBlock();
    expect(block).toContain("brainpick compile --root .");
    expect(block).not.toContain("--root <bundle>");
    expect(block).not.toContain("not always the repo root");
    const v1 = `${RITUAL_BEGIN_PREFIX}1) -->\n1. run \`brainpick compile --root <bundle>\`\n${RITUAL_END_MARKER}\n`;
    expect(installRitual("# A\n\n" + v1)).toBe("# A\n\n" + block);
  });

  test("installs directly below the report block, above henxels", () => {
    const text = "# A\n\nIntro.\n\n" + REPORT_PLACEHOLDER + "\n\n<!-- henxels:begin -->\nc\n<!-- henxels:end -->\n";
    const out = installRitual(text);
    const after = out.slice(out.indexOf(REPORT_END_MARKER) + REPORT_END_MARKER.length);
    expect(after.startsWith("\n\n" + RITUAL_BEGIN_PREFIX)).toBe(true);
    expect(out.indexOf(RITUAL_END_MARKER)).toBeLessThan(out.indexOf("<!-- henxels:begin -->"));
    expect(out).toContain("Intro.");
    expect(out).toContain("\nc\n");
  });

  test("without a report it follows the report placement", () => {
    const out = installRitual("# A\n\nIntro.\n\n<!-- henxels:begin -->\nc\n<!-- henxels:end -->\n");
    expect(out.indexOf(RITUAL_BEGIN_PREFIX)).toBeLessThan(out.indexOf("<!-- henxels:begin -->"));
    expect(installRitual("# A\n").endsWith(RITUAL_END_MARKER + "\n")).toBe(true);
  });

  test("is idempotent and replaces an older version in place", () => {
    const once = installRitual("# A\n");
    expect(installRitual(once)).toBe(once);
    const stale = once
      .replace(`${RITUAL_BEGIN_PREFIX}${RITUAL_VERSION}) -->`, `${RITUAL_BEGIN_PREFIX}0) -->`)
      .replace("git pull --ff-only", "OLD TEXT");
    expect(installRitual(stale)).toBe(once);
  });

  test("agents-md installs it below the report and says so", async () => {
    const { repo, bundle } = gitRepoWithBundle();
    const lines: string[] = [];
    expect(await runIntegrate("agents-md", bundle, { print: (l) => lines.push(l) })).toBe(0);
    const text = readFileSync(join(repo, "AGENTS.md"), "utf8");
    expect(text.indexOf(REPORT_END_MARKER)).toBeLessThan(text.indexOf(RITUAL_BEGIN_PREFIX));
    expect(lines.join("\n")).toContain("ritual: installed");
    lines.length = 0;
    await runIntegrate("agents-md", bundle, { print: (l) => lines.push(l) });
    expect(lines.join("\n")).toContain("ritual: already current");
  });

  test.each(["claude-code", "claude-desktop", "opencode", "dsh", "antigravity"])("%s installs it only into an existing AGENTS.md", async (target) => {
    const { repo, bundle } = gitRepoWithBundle();
    const lines: string[] = [];
    expect(await runIntegrate(target, bundle, { print: (l) => lines.push(l) })).toBe(0);
    expect(existsSync(join(repo, "AGENTS.md"))).toBe(false);
    expect(lines.join("\n")).toContain("no AGENTS.md");
    writeFileSync(join(repo, "AGENTS.md"), "# A\n", "utf8");
    expect(await runIntegrate(target, bundle, silent)).toBe(0);
    expect(readFileSync(join(repo, "AGENTS.md"), "utf8")).toContain(RITUAL_BEGIN_PREFIX);
  });

  test("dry-run names the ritual without writing", async () => {
    const { repo, bundle } = gitRepoWithBundle();
    writeFileSync(join(repo, "AGENTS.md"), "# A\n", "utf8");
    const lines: string[] = [];
    await runIntegrate("agents-md", bundle, { dryRun: true, print: (l) => lines.push(l) });
    expect(lines.join("\n")).toContain("ritual");
    expect(readFileSync(join(repo, "AGENTS.md"), "utf8")).toBe("# A\n");
  });

  test("compile never touches the ritual block", async () => {
    const { repo, bundle } = gitRepoWithBundle();
    await runIntegrate("agents-md", bundle, silent);
    const agents = join(repo, "AGENTS.md");
    const before = readFileSync(agents, "utf8");
    await runCompile(bundle, true);
    const after = readFileSync(agents, "utf8");
    const slice = (t: string) => t.slice(t.indexOf(RITUAL_BEGIN_PREFIX), t.indexOf(RITUAL_END_MARKER));
    expect(slice(after)).toBe(slice(before));
  });
});

// -- integrate resolves the bundle from brainpick.toml, honours --target, quotes YAML --

const NASTY = 'Use when: brewing # coffee, "quoted" and more';

/** --root holds brainpick.toml; the bundle is a subdir (`_brain`); two skill pages,
 * only one exported, whose description needs YAML quoting. */
async function tomlRepo(): Promise<string> {
  const repo = tempDir();
  mkdirSync(join(repo, ".git"), { recursive: true });
  writeFileSync(join(repo, "brainpick.toml"), '[bundle]\nroot = "_brain"\n', "utf8");
  mkdirSync(join(repo, "_brain", "skills"), { recursive: true });
  for (const [name, extra] of [
    ["exported", `export: agent-skill\ndescription: ${JSON.stringify(NASTY)}\n`],
    ["private", ""],
  ]) {
    const title = name[0].toUpperCase() + name.slice(1);
    writeFileSync(join(repo, "_brain", "skills", `${name}.md`), `---\ntype: skill\ntitle: ${title}\n${extra}---\n# ${title}\n`, "utf8");
  }
  await runCompile(join(repo, "_brain")); // the CLI resolves [bundle] root before compiling
  return repo;
}

const frontmatter = (text: string) => parseYaml(text.split("---")[1]);

describe("integrate root, target and YAML quoting", () => {
  test("finds exported skills via the config root", async () => {
    const repo = await tomlRepo();
    expect(await runIntegrate("claude-code", repo, silent)).toBe(0);
    const skills = join(repo, ".claude", "skills");
    expect(existsSync(join(skills, "exported", "SKILL.md"))).toBe(true);
    expect(existsSync(join(skills, "private"))).toBe(false);
  });

  test("skillsDir redirects skill and stubs", async () => {
    const repo = await tomlRepo();
    const target = tempDir();
    expect(await runIntegrate("claude-code", repo, { ...silent, skillsDir: target })).toBe(0);
    expect(existsSync(join(target, "exported", "SKILL.md"))).toBe(true);
    expect(existsSync(join(target, "brainpick", "SKILL.md"))).toBe(true);
    expect(existsSync(join(target, "private"))).toBe(false);
    expect(existsSync(join(repo, ".claude"))).toBe(false);
  });

  test("stub frontmatter parses back to the original description", async () => {
    const repo = await tomlRepo();
    await runIntegrate("claude-code", repo, silent);
    const text = readFileSync(join(repo, ".claude", "skills", "exported", "SKILL.md"), "utf8");
    expect(frontmatter(text)).toEqual({ name: "exported", description: NASTY });
    for (const tricky of ['"starts with a quote', "ends with colon:", "- dash", "ä: ö # å", "[x]"]) {
      const stub = renderSkillStub({ path: "skills/x.md", title: "X", description: tricky, depends_on: [], tools: [], export: [] } as never);
      expect(frontmatter(stub).description).toBe(tricky);
    }
  });

  test("name and blank description stay valid YAML", () => {
    const stub = renderSkillStub({ path: "skills/yes.md", title: "Yes", description: "  \n ", depends_on: [], tools: [], export: [] } as never);
    expect(stub).toContain('name: "yes"'); // default YAML 1.2 parsing would not catch a bare `yes`
    expect(frontmatter(stub)).toEqual({ name: "yes", description: "Yes" });
  });

  test("YAML line-break characters in a description are flattened", () => {
    const stub = renderSkillStub({ path: "skills/x.md", title: "X", description: "a\u0085b\u2028c", depends_on: [], tools: [], export: [] } as never);
    expect(frontmatter(stub).description).toBe("a b c");
  });

  test("never overwrites a skill it did not write", async () => {
    const target = tempDir();
    const own = join(target, "exported", "SKILL.md");
    mkdirSync(dirname(own), { recursive: true });
    writeFileSync(own, "---\nname: exported\n---\nhand-written\n", "utf8");
    const lines: string[] = [];
    expect(await runIntegrate("claude-code", await tomlRepo(), { print: (l) => lines.push(l), skillsDir: target })).toBe(0);
    expect(readFileSync(own, "utf8")).toMatch(/hand-written\n$/);
    expect(lines.join("\n")).toContain("not written by brainpick");
  });

  test("skillsDir and symlink are rejected for agents-md", async () => {
    const lines: string[] = [];
    const code = await runIntegrate("agents-md", await tomlRepo(), { print: (l) => lines.push(l), skillsDir: tempDir() });
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("--target/--link do not apply to agents-md");

    lines.length = 0;
    const linkCode = await runIntegrate("agents-md", await tomlRepo(), { print: (l) => lines.push(l), symlink: true });
    expect(linkCode).toBe(1);
    expect(lines.join("\n")).toContain("--target/--link do not apply to agents-md");
  });
});

describe("modular harness adapters (dsh, antigravity, claude-desktop, --link)", () => {
  test("dsh writes the skill under .claude/skills and prints cordis.patch.yml insert", async () => {
    const { repo, bundle } = gitRepoWithBundle();
    const lines: string[] = [];
    expect(await runIntegrate("dsh", bundle, { print: (l) => lines.push(l) })).toBe(0);
    expect(readFileSync(join(repo, SKILL_DESTINATIONS["dsh"]), "utf8")).toBe(readFileSync(CANONICAL, "utf8"));
    const out = lines.join("\n");
    expect(out).toContain("@deepseek-ai/dsh-mcp-client");
    expect(out).toContain("cordis.patch.yml");
    expect(out).toContain("serverName: brainpick");
    expect(out).toContain(JSON.stringify(bundle));
    expect(out).not.toContain("claude mcp add");
  });

  test("antigravity writes .agents/skills and prints mcp_config.json + hooks.json", async () => {
    const repo = await tomlRepo();
    const lines: string[] = [];
    expect(await runIntegrate("antigravity", repo, { print: (l) => lines.push(l) })).toBe(0);
    expect(readFileSync(join(repo, SKILL_DESTINATIONS["antigravity"]), "utf8")).toBe(readFileSync(CANONICAL, "utf8"));
    expect(existsSync(join(repo, ".agents", "skills", "exported", "SKILL.md"))).toBe(true);
    const out = lines.join("\n");
    expect(out).toContain("mcp_config.json");
    expect(out).toContain('"mcpServers"');
    expect(out).toContain("hooks.json");
    expect(out).toContain("SessionStart");
    expect(out).toContain("grep_search|find_by_name");
    expect(out).toContain("printf '%s");
    expect(out).toContain("decision");
    expect(out).toContain("allow");
  });

  test("antigravity native plugin hooks.json PreToolUse command emits valid JSON", async () => {
    const { execFileSync } = await import("node:child_process");
    const hooks = JSON.parse(readFileSync(join(REPO_ROOT, "integrations", "antigravity", "hooks.json"), "utf8")) as {
      brainpick: { PreToolUse: Array<{ hooks: Array<{ command: string }> }> };
    };
    const cmd = hooks.brainpick.PreToolUse[0]!.hooks[0]!.command;
    const stdout = execFileSync("sh", ["-c", cmd], { encoding: "utf8" });
    const parsed = JSON.parse(stdout) as { decision: string; reason: string };
    expect(parsed.decision).toBe("allow");
    expect(parsed.reason).toContain("brain_search");
  });

  test("claude-desktop skips repo skills by default, warns on --link without --target, and prints claude_desktop_config.json", async () => {
    const repo = await tomlRepo();
    const lines: string[] = [];
    expect(await runIntegrate("claude-desktop", repo, { print: (l) => lines.push(l) })).toBe(0);
    expect(existsSync(join(repo, ".claude"))).toBe(false);
    expect(lines.join("\n")).toContain("claude_desktop_config.json");

    lines.length = 0;
    expect(await runIntegrate("claude-desktop", repo, { print: (l) => lines.push(l), symlink: true })).toBe(0);
    expect(lines.join("\n")).toContain("--link has no effect");

    const target = tempDir();
    expect(await runIntegrate("claude-desktop", repo, { ...silent, skillsDir: target })).toBe(0);
    expect(existsSync(join(target, "brainpick", "SKILL.md"))).toBe(true);
    expect(existsSync(join(target, "exported", "SKILL.md"))).toBe(true);
  });

  test("symlink mode links SKILL.md and guards hand-written skills, directories, and dangling symlinks", async () => {
    const { lstatSync, realpathSync, symlinkSync } = await import("node:fs");
    const { repo, bundle } = gitRepoWithBundle();
    expect(await runIntegrate("antigravity", bundle, { ...silent, symlink: true, dryRun: true })).toBe(0);
    expect(existsSync(join(repo, ".agents"))).toBe(false);

    expect(await runIntegrate("antigravity", bundle, { ...silent, symlink: true })).toBe(0);
    const dest = join(repo, SKILL_DESTINATIONS["antigravity"]);
    expect(lstatSync(dest).isSymbolicLink()).toBe(true);
    expect(realpathSync(dest)).toBe(realpathSync(skillPath()));
    // idempotent on re-run
    expect(await runIntegrate("antigravity", bundle, { ...silent, symlink: true })).toBe(0);
    expect(lstatSync(dest).isSymbolicLink()).toBe(true);

    // Never overwrites a hand-written brainpick/SKILL.md
    const customTarget = tempDir();
    const hand = join(customTarget, "brainpick", "SKILL.md");
    mkdirSync(dirname(hand), { recursive: true });
    writeFileSync(hand, "# Hand-written custom skill\n", "utf8");
    const lines: string[] = [];
    expect(await runIntegrate("antigravity", bundle, { print: (l) => lines.push(l), skillsDir: customTarget, symlink: true })).toBe(0);
    expect(lstatSync(hand).isSymbolicLink()).toBe(false);
    expect(readFileSync(hand, "utf8")).toBe("# Hand-written custom skill\n");
    expect(lines.join("\n")).toContain("not written by brainpick");

    // Refuses to unlink a directory at brainpick/SKILL.md
    const dirTarget = tempDir();
    mkdirSync(join(dirTarget, "brainpick", "SKILL.md"), { recursive: true });
    lines.length = 0;
    expect(await runIntegrate("antigravity", bundle, { print: (l) => lines.push(l), skillsDir: dirTarget, symlink: true })).toBe(1);
    expect(lines.join("\n")).toContain("is a directory");

    // Exported stub skips a dangling symlink rather than following it
    const toml = await tomlRepo();
    const escapeTarget = join(tempDir(), "outside-write.md");
    const stubTarget = tempDir();
    const dangling = join(stubTarget, "exported", "SKILL.md");
    mkdirSync(dirname(dangling), { recursive: true });
    symlinkSync(escapeTarget, dangling);
    lines.length = 0;
    expect(await runIntegrate("claude-code", toml, { print: (l) => lines.push(l), skillsDir: stubTarget })).toBe(0);
    expect(existsSync(escapeTarget)).toBe(false);
    expect(lines.join("\n")).toContain("is a symlink");
  });
});
