---
type: reference
about: thing
title: "agent.instructions"
description: "Optional path to a config-level always-on instructions markdown file — never compiled or vectorized, silently skipped when absent, injected via MCP instructions and harness adapters."
tags: [config, spec, agent]
timestamp: 2026-11-25T20:15:00+02:00
---

# agent.instructions

`instructions` under `[agent]` names an optional markdown file carrying
always-on rules that an agent must remember before running any search. Like
[agent.persona](agent-persona.md), it is **pure configuration**, never compiled
knowledge:

- Automatically excluded from bundle scans, `index.md`, `t1/timeline.json`, T2
  vectors, and T3 graphs — even when stored inside [bundle.root](bundle-root.md).
- Silently skipped when empty or when the file does not exist on disk.
- Injected into the MCP server `instructions` handshake after `persona` (in
  federated mode, cortex first, then the active `here` overlay, deduplicated by
  real path) and referenced by [brainpick integrate](../cli/integrate.md)
  harness snippets.

**Security boundary:** When set in committed `brainpick.toml`, the resolved path
(following symlinks) must stay inside the directory containing `brainpick.toml`.
Paths outside that directory (`~`, absolute paths, `..`) are allowed only in
machine-local `brainpick.local.toml` or via the `BRAINPICK_AGENT_INSTRUCTIONS`
environment variable.

See also [agent.persona](agent-persona.md) and
[Config layering and precedence](layering.md). Back to
[Configuration reference](../../reference-config.md).
