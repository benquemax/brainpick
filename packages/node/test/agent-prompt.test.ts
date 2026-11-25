/** [agent] optional persona and always-on instructions: config-level, never compiled/indexed,
 * injected natively via MCP instructions and per-harness adapters. */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import { renderAgentPrompt, resolveAgentPromptFiles } from "../src/agent-prompt";
import { checkFresh, runCompile } from "../src/compile/pipeline";
import { loadConfig } from "../src/config";
import { Brain, BrainSet, CORTEX, IMPLANT, resolveBrainSet } from "../src/federation";
import { runIntegrate } from "../src/integrate";
import { instructionsFor, searchPayload } from "../src/mcp";
import { buildApp } from "../src/serve/app";
import { ServeState } from "../src/serve/state";
import { cleanup, FIXTURE_BUNDLES, tempDir } from "./helpers";

afterEach(cleanup);

function copyBundle(name = "kotiaurinko"): string {
  const dest = join(tempDir(), name);
  cpSync(join(FIXTURE_BUNDLES, name), dest, { recursive: true });
  return dest;
}

describe("[agent] config-level persona and always-on instructions", () => {
  test("parses [agent] cleanly without warnings", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "brainpick.toml"), '[agent]\npersona = "persona.md"\ninstructions = "instructions.md"\n');
    const warnings: string[] = [];
    const cfg = loadConfig(dir, process.env, (w) => warnings.push(w));
    expect(warnings).toEqual([]);
    expect(cfg.agent.persona).toBe("persona.md");
    expect(cfg.agent.instructions).toBe("instructions.md");
  });

  test("absent files are silently skipped", () => {
    const dir = tempDir();
    writeFileSync(
      join(dir, "brainpick.toml"),
      '[agent]\npersona = "missing-persona.md"\ninstructions = "missing-instructions.md"\n',
    );
    const cfg = loadConfig(dir);
    expect(resolveAgentPromptFiles(dir, cfg)).toEqual([]);
    expect(renderAgentPrompt(dir, cfg)).toBeNull();
  });

  test("existing files load persona first, then instructions", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "brainpick.toml"), '[agent]\npersona = "persona.md"\ninstructions = "instructions.md"\n');
    writeFileSync(join(dir, "persona.md"), "You are Kuura, a calm Nordic engineer.");
    writeFileSync(join(dir, "instructions.md"), "Always reply concisely in Finnish.");
    const cfg = loadConfig(dir);
    const files = resolveAgentPromptFiles(dir, cfg);
    expect(files.map((f) => f.role)).toEqual(["persona", "instructions"]);
    const rendered = renderAgentPrompt(dir, cfg)!;
    expect(rendered.indexOf("Kuura")).toBeLessThan(rendered.indexOf("Always reply concisely in Finnish."));
  });

  test("never compiled, indexed, or returned in search", async () => {
    const bundle = copyBundle();
    writeFileSync(join(bundle, "brainpick.toml"), '[agent]\npersona = "persona.md"\ninstructions = "instructions.md"\n');
    writeFileSync(join(bundle, "persona.md"), "# Persona\n\nSecret identity token: XYZZY_PERSONA_SENTINEL.\n");
    writeFileSync(join(bundle, "instructions.md"), "# Always\n\nMandatory directive: XYZZY_INSTRUCTIONS_SENTINEL.\n");
    await runCompile(bundle);

    const docsLines = readFileSync(join(bundle, ".brainpick", "t1", "docs.jsonl"), "utf8").trim().split("\n");
    const paths = new Set(docsLines.map((line) => (JSON.parse(line) as { path: string }).path));
    expect(paths.has("persona.md")).toBe(false);
    expect(paths.has("instructions.md")).toBe(false);
    expect(readFileSync(join(bundle, "index.md"), "utf8")).not.toContain("XYZZY_PERSONA_SENTINEL");

    const state = new ServeState(bundle, loadConfig(bundle));
    expect((await searchPayload(state, "XYZZY_PERSONA_SENTINEL"))["hits"]).toEqual([]);
    expect((await searchPayload(state, "XYZZY_INSTRUCTIONS_SENTINEL"))["hits"]).toEqual([]);
  });

  test("MCP instructions include single and federated [agent] prompts", async () => {
    const cortexDir = copyBundle("kotiaurinko");
    writeFileSync(join(cortexDir, "brainpick.toml"), '[agent]\npersona = "persona.md"\ninstructions = "instructions.md"\n');
    writeFileSync(join(cortexDir, "persona.md"), "Identity: Kuura.");
    writeFileSync(join(cortexDir, "instructions.md"), "Rule: never guess paths.");
    await runCompile(cortexDir);

    const singleText = instructionsFor(new ServeState(cortexDir, loadConfig(cortexDir)));
    expect(singleText).toContain("Identity: Kuura.");
    expect(singleText).toContain("Rule: never guess paths.");

    const implantDir = copyBundle("kotikirja");
    writeFileSync(join(implantDir, "brainpick.toml"), '[agent]\ninstructions = "project-rules.md"\n');
    writeFileSync(join(implantDir, "project-rules.md"), "Project rule: keep commits small.");
    await runCompile(implantDir);

    const set = new BrainSet([
      new Brain({ alias: "brain", root: cortexDir, role: CORTEX, here: false }),
      new Brain({ alias: "kirja", root: implantDir, role: IMPLANT, here: true }),
    ]);
    const fedText = instructionsFor(set);
    expect(fedText).toContain("Identity: Kuura.");
    expect(fedText).toContain("Rule: never guess paths.");
    expect(fedText).toContain("Project rule: keep commits small.");
    expect(fedText.indexOf("Identity: Kuura.")).toBeLessThan(fedText.indexOf("Project rule: keep commits small."));
  });

  test("integrate emits harness-native [agent] wiring when files exist", async () => {
    const repo = join(tempDir(), "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    cpSync(join(FIXTURE_BUNDLES, "kotiaurinko"), join(repo, "_brain"), { recursive: true });
    writeFileSync(
      join(repo, "brainpick.toml"),
      '[bundle]\nroot = "_brain"\n\n[agent]\npersona = "persona.md"\ninstructions = "instructions.md"\n',
    );
    const persona = join(repo, "persona.md");
    const instructions = join(repo, "instructions.md");
    writeFileSync(persona, "Identity: Kuura.");
    writeFileSync(instructions, "Always be direct.");

    const run = async (target: string) => {
      const lines: string[] = [];
      expect(await runIntegrate(target, repo, { print: (l) => lines.push(l) })).toBe(0);
      return lines.join("\n");
    };

    const agOut = await run("antigravity");
    expect(agOut).toContain(persona);
    expect(agOut).toContain("~/.gemini/config/rules");

    const ccOut = await run("claude-code");
    expect(ccOut).toContain(`@${persona}`);
    expect(ccOut).toContain(`@${instructions}`);

    const ocOut = await run("opencode");
    expect(ocOut).toContain('"instructions"');
    expect(ocOut).toContain(persona);

    const dshOut = await run("dsh");
    expect(dshOut).toContain(persona);
    expect(dshOut).toContain(instructions);

    const cdOut = await run("claude-desktop");
    expect(cdOut).toContain("persona.md");
    expect(cdOut).toContain("MCP instructions");
  });

  test("subdir bundle (_brain and ./_brain) excludes agent files from compile, checkFresh, timeline, and injects in serve/federation", async () => {
    for (const bundleDecl of ["_brain", "./_brain"]) {
      const repo = join(tempDir(), `repo_${bundleDecl.replace(/[./]/g, "_")}`);
      cpSync(join(FIXTURE_BUNDLES, "kotiaurinko"), join(repo, "_brain"), { recursive: true });
      writeFileSync(
        join(repo, "brainpick.toml"),
        `[bundle]\nroot = "${bundleDecl}"\n\n[agent]\npersona = "_brain/persona.md"\ninstructions = "instructions.md"\n`,
      );
      writeFileSync(join(repo, "_brain", "persona.md"), "Subdir persona: KUURA_SUBDIR_TOKEN.\n");
      writeFileSync(join(repo, "instructions.md"), "Subdir rule: STAY_CONCISE.\n");

      execFileSync("git", ["init", "-q"], { cwd: repo });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });
      execFileSync("git", ["add", "-A"], { cwd: repo });
      execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: repo });

      await runCompile(repo);
      expect(checkFresh(repo).fresh).toBe(true);

      const docsLines = readFileSync(join(repo, "_brain", ".brainpick", "t1", "docs.jsonl"), "utf8").trim().split("\n");
      const paths = new Set(docsLines.map((line) => (JSON.parse(line) as { path: string }).path));
      expect(paths.has("persona.md")).toBe(false);

      const timelinePath = join(repo, "_brain", ".brainpick", "t1", "timeline.json");
      expect(readFileSync(timelinePath, "utf8")).not.toContain("persona.md");

      const handles = await buildApp(repo);
      try {
        const serveInstructions = instructionsFor(handles.state);
        expect(serveInstructions).toContain("KUURA_SUBDIR_TOKEN");
        expect(serveInstructions).toContain("STAY_CONCISE");
      } finally {
        await handles.close();
      }

      const bset = resolveBrainSet([repo]);
      expect(instructionsFor(bset)).toContain("KUURA_SUBDIR_TOKEN");
    }
  });

  test("shared brainpick.toml confines paths inside configRoot; local and env allow external paths", () => {
    const base = tempDir();
    const secret = join(base, "outside.md");
    writeFileSync(secret, "EXTERNAL_AGENT_TEXT");

    for (const [idx, badPath] of ["../outside.md", secret, "~/outside.md"].entries()) {
      const repo = join(base, `bad_${idx}`);
      mkdirSync(repo);
      writeFileSync(join(repo, "brainpick.toml"), `[agent]\npersona = ${JSON.stringify(badPath)}\n`);
      const cfg = loadConfig(repo, { HOME: base });
      const warnings: string[] = [];
      const spy = vi.spyOn(console, "warn").mockImplementation((msg: unknown) => warnings.push(String(msg)));
      try {
        const files = resolveAgentPromptFiles(repo, cfg, { HOME: base });
        expect(files).toEqual([]);
      } finally {
        spy.mockRestore();
      }
      expect(warnings.some((w) => w.includes("brainpick.local.toml"))).toBe(true);
    }

    // Escaping symlink inside repo declared in shared brainpick.toml is rejected too
    const symRepo = join(base, "sym_repo");
    mkdirSync(symRepo);
    symlinkSync(secret, join(symRepo, "escape.md"));
    writeFileSync(join(symRepo, "brainpick.toml"), '[agent]\npersona = "escape.md"\n');
    const symWarnings: string[] = [];
    const symSpy = vi.spyOn(console, "warn").mockImplementation((msg: unknown) => symWarnings.push(String(msg)));
    try {
      expect(resolveAgentPromptFiles(symRepo, loadConfig(symRepo), process.env)).toEqual([]);
    } finally {
      symSpy.mockRestore();
    }
    expect(symWarnings.some((w) => w.includes("brainpick.local.toml"))).toBe(true);

    // Machine-local brainpick.local.toml IS trusted
    const localRepo = join(base, "local_repo");
    mkdirSync(localRepo);
    writeFileSync(join(localRepo, "brainpick.local.toml"), `[agent]\npersona = ${JSON.stringify(secret)}\n`);
    expect(renderAgentPrompt(localRepo, loadConfig(localRepo))).toBe("EXTERNAL_AGENT_TEXT");

    // Env override IS trusted
    const envRepo = join(base, "env_repo");
    mkdirSync(envRepo);
    const env = { ...process.env, BRAINPICK_AGENT_INSTRUCTIONS: secret };
    expect(renderAgentPrompt(envRepo, loadConfig(envRepo, env), env)).toBe("EXTERNAL_AGENT_TEXT");
  });

  test("non-UTF-8 file is skipped, federated dedup works, and fallback uses first brain", () => {
    const badDir = join(tempDir(), "bad_utf8");
    mkdirSync(badDir);
    writeFileSync(join(badDir, "brainpick.toml"), '[agent]\npersona = "binary.md"\n');
    writeFileSync(join(badDir, "binary.md"), Buffer.from([0xff, 0xfe, 0x00, 0x80, 0x6e, 0x6f, 0x74]));
    expect(resolveAgentPromptFiles(badDir, loadConfig(badDir))).toEqual([]);

    const cortex = copyBundle("kotiaurinko");
    writeFileSync(join(cortex, "brainpick.toml"), '[agent]\npersona = "p.md"\n');
    writeFileSync(join(cortex, "p.md"), "UNIQUE_CORTEX_LINE");
    const other = copyBundle("kotikirja");

    const both = new BrainSet([
      new Brain({ alias: "brain", root: cortex, role: CORTEX, here: true }),
      new Brain({ alias: "kirja", root: other, role: IMPLANT, here: false }),
    ]);
    const text = instructionsFor(both);
    expect(text.split("UNIQUE_CORTEX_LINE").length - 1).toBe(1);

    const fallback = new BrainSet([
      new Brain({ alias: "a", root: cortex, role: IMPLANT, here: false }),
      new Brain({ alias: "b", root: other, role: IMPLANT, here: false }),
    ]);
    expect(instructionsFor(fallback)).toContain("UNIQUE_CORTEX_LINE");
  });
});
