---
type: reference
about: concept
title: Agent integrations
description: How brainpick meets agents where they live — a shipped Agent Skill, one-command integrations for each harness, four CLI query mirrors, and an AGENTS.md brain report that teaches graph-before-grep.
tags: [agents]
timestamp: 2026-11-25T19:16:00+02:00
---

# Agent integrations

Compiling a brain is only half the job; the other half is making sure agents
actually *use* it. Brainpick ships an **Agent Skill**, modular per-harness
**integrations** (one small adapter module per host in `harnesses/` across both
engines), terminal **query mirrors** of the [MCP tools](mcp-tools.md),
and an opt-in **brain report** it writes into your `AGENTS.md` — so the first
instinct becomes *ask the brain*, not *grep the files*.

## Graph-before-grep

A compiled brain knows titles, descriptions, links, and neighbors; raw grep knows
only strings. The whole integration layer exists to install one habit: **consult
the brain before grepping or answering.** Start with `brain_overview`, narrow with
[search](search-modes.md), open with `brain_read`, and walk `brain_neighbors` —
grep is the fallback when the brain comes up short.

## The Agent Skill

One canonical [Anthropic Agent Skill](https://agentskills.io) rides inside both
engines. It teaches a small model, in short imperatives: when to consult the brain,
the five MCP tools with one-line examples, their CLI equivalents, the guarded-write
conventions, and the bearer-token etiquette. `brainpick integrate` drops it where a
harness will read it, and a parity test keeps every shipped copy byte-identical to
the source of truth.

## The `integrate` command

`brainpick integrate <target>` wires brainpick into a harness — additively, never
editing settings for you. Each harness lives in its own isolated adapter module
under `harnesses/` (in both Python and Node), so adding a new host never tangles
core integration or federation code:

- **`claude-code`** writes (or `--link` symlinks) the skill to `.claude/skills/brainpick/SKILL.md`, then
  prints a paste-able graph-before-grep `PreToolUse` hook and the `claude mcp add`
  snippet.
- **`claude-desktop`** skips repo-local skills unless `--target` is passed, and
  prints the OS-aware `claude_desktop_config.json` MCP snippet (single and federated).
- **`dsh`** (DeepSeek Harness) writes the skill under `.claude/skills/` and prints
  the `cordis.patch.yml` insert for `@deepseek-ai/dsh-mcp-client`.
- **`antigravity`** writes (or `--link` symlinks) the skill under `.agents/skills/`
  (or `--target ~/.gemini/config/skills`), prints the `~/.gemini/config/mcp_config.json`
  snippet plus Antigravity `hooks.json` (`SessionStart` + `PreToolUse`), and points
  at the native plugin bundle in `integrations/antigravity/`.
- **`opencode`** writes the skill under `.opencode/skills/` and prints the
  `opencode.json` MCP server snippet.
- **`agents-md`** ensures an `AGENTS.md` exists (the one place integrate may create a
  file), installs the report markers, and compiles so the block fills.

Every target also installs [the brain ritual](brain-ritual.md) below the
report — the four habits that make the brain shared memory: pull and compile
at session start, consult before grepping, record while working, commit and
push before finishing. The skill says the same, so a harness that loads
skills but not AGENTS.md hears it too.

In a brain, the harness targets also write one pointer stub per skill that
declares `export: agent-skill` — `<skills dir>/<stem>/SKILL.md`, front matter
plus "read it in the brain" ([Skills](skills.md)) — so a procedure fires on its
trigger even in a session that never opened the brain.
Every target takes `--dry-run` to preview without writing, and detects the repo root
so the skill lands beside the code, not inside the bundle. It reuses the same MCP
snippets [onboarding](onboarding.md) hands out — which also teach the one-entry
shape: register each brain once with [brainpick register](reference/cli/register.md),
add a single user-scope `brainpick mcp` entry, and every registered brain plus
the project the agent works in answers through it ([federation](federation.md)).

## Config-level persona and always-on instructions (`[agent]`)

Optional `[agent]` keys in `brainpick.toml` (`persona` and `instructions`) point
at plain markdown files carrying the agent's identity and mandatory directives
that must never be forgotten between turns. They are treated as pure
configuration — never compiled, indexed, or vectorized — and silently skipped
when absent. When present on disk, brainpick injects them automatically through
the MCP server's `instructions` handshake (cortex first, plus active `here`
overlay in federated mode), and every harness adapter prints its native
include/symlink snippet (`~/.gemini/config/rules/` for Antigravity, `@path` for
Claude Code, `instructions` array for OpenCode, profile/symlink for `dsh`, and
automatic MCP `instructions` for Claude Desktop).

## The CLI query mirrors

The four read tools are also plain CLI verbs — the same router and state the MCP
tools and REST serve, with no server running:

```bash
brainpick overview
brainpick search "vuorovesi" --mode auto --limit 8
brainpick read kuu
brainpick neighbors kuu --depth 2
```

Add `--json` for the raw MCP payload a machine would get. When the brain is not
compiled yet, a mirror prints a compile instruction instead of crashing; a stale
brain still answers and notes that a recompile is due. (Writes stay on the
[guarded](guarded-writes.md) MCP path — the mirrors are read-only.)

## The AGENTS.md brain report

When an `AGENTS.md` carries the markers
`<!-- brainpick:begin report … -->` / `<!-- brainpick:end report -->`, every compile
refreshes the block between them — same hash-stamped fence mechanics as the generated
index. The report is deterministic and byte-identical across engines: a
graph-before-grep directive, the counts, the tier status, the top hub documents by
total degree, the orphans, and the bundle root. In a brain two sections join
them, each present only when the bundle holds at least one entry: `Conventions
(these apply to you):` — every `type: convention` doc as `Title (path) —
description`, sorted by path ([Conventions](conventions.md)) — and, below it,
`Skills (read before improvising):` ([Skills](skills.md)); the rules sit on
the page a harness loads before it calls any tool. Compile only *refreshes* an existing
block; it never creates the file, and unmarked `AGENTS.md` files are never touched.
The `Bundle root:` line doubles as the block's ownership claim: compile looks in
the bundle's own `AGENTS.md` and in the one at the git root above it, but writes
only a block that names the bundle being compiled (or the fresh placeholder,
which the first compile claims). A block naming another bundle — the repo's own
brain, when what is being compiled is a scratch bundle under `_temp/` — is left
byte-for-byte alone with a warning naming both.
Two lines are deliberately outside that determinism: when a newer brainpick is
published, an `Engine:` line names it and the upgrade command
([Update notice](update-notice.md)); when releases have happened since the
brain was last compiled, or its brain format is behind, a `What's new:` line
names the command to run ([What's new notice](whats-new.md)).
