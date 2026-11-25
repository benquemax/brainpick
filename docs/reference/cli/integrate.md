---
type: reference
about: thing
title: "brainpick integrate"
description: "Install brainpick into an agent harness — the skill, an MCP snippet, the brain report and the brain ritual — additively, with --dry-run."
tags: [cli, spec]
timestamp: 2026-11-25T19:16:00+02:00
---

# brainpick integrate

`brainpick integrate TARGET [--root DIR] [--target DIR] [--link] [--dry-run]` wires brainpick into an agent harness
additively — it never edits your settings for you. Each harness is implemented as an isolated adapter module under `harnesses/` in both engines. `TARGET` is one of:

- `claude-code` — writes the skill to `.claude/skills/brainpick/SKILL.md`, then prints a graph-before-grep `PreToolUse` hook and the `claude mcp add` snippet.
- `claude-desktop` — prints the `claude_desktop_config.json` MCP snippet (Linux, macOS, Windows); writes skills only if `--target` is passed.
- `opencode` — writes the skill under `.opencode/skills/` and prints the `opencode.json` MCP server snippet.
- `dsh` — writes the skill under the `.claude/skills` convention DeepSeek Harness shares and prints the `cordis.patch.yml` insert.
- `antigravity` — writes the skill under `.agents/skills/` (or `--target ~/.gemini/config/skills`) and prints `~/.gemini/config/mcp_config.json` plus Antigravity `hooks.json` (`SessionStart` + `PreToolUse`) and the native plugin path (`integrations/antigravity/`).
- `agents-md` — ensures an `AGENTS.md` exists (the one file integrate may create), installs the report markers, and compiles so the block fills.

Pass `--link` on any harness target to symlink `SKILL.md` to the canonical shipped skill instead of copying it.

Every target also installs [the brain ritual](../../brain-ritual.md) — a static
`brainpick:begin ritual (v3)` block directly below the report: pull and
compile first, consult before grepping, record while working, commit and
push last. `agents-md` creates the file for it; the harness targets install it
only into an `AGENTS.md` that exists, and an older block is replaced in place.

`--root` is where `brainpick.toml` lives; the compiled bundle (and its exported
skills) is resolved from `[bundle] root`. `--target DIR` writes the skill and the
exported-skill stubs (only pages with `export: agent-skill`) into `DIR/<name>/SKILL.md`
instead of the repo-level skills directory, e.g. `--target ~/.claude/skills` for a
user-level harness. Stub descriptions are emitted as valid YAML.

Add `--dry-run` to preview without writing. This is the machinery of
[agent integrations](../../agent-integrations.md); the report it installs is
refreshed by the [compile pipeline](../../compile-pipeline.md). Back to [CLI reference](../../reference-cli.md).
