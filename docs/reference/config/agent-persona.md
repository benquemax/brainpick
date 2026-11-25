---
type: reference
about: thing
title: "agent.persona"
description: "Optional path to a config-level persona markdown file — never compiled or vectorized, silently skipped when absent, injected via MCP instructions and harness adapters."
tags: [config, spec, agent]
timestamp: 2026-11-25T20:15:00+02:00
---

# agent.persona

`persona` under `[agent]` names an optional markdown file defining the agent's
identity, voice, or standing character. It is **pure configuration**, never
compiled knowledge:

- Automatically excluded from bundle scans, `index.md`, `t1/timeline.json`, T2
  vectors, and T3 graphs — even when stored inside [bundle.root](bundle-root.md).
- Silently skipped when empty or when the file does not exist on disk.
- Injected into the MCP server `instructions` handshake (in federated mode, the
  cortex's persona loads first, followed by the active `here` overlay) and
  referenced by [brainpick integrate](../cli/integrate.md) harness snippets.

**Security boundary:** When set in committed `brainpick.toml`, the resolved path
(following symlinks) must stay inside the directory containing `brainpick.toml`.
Paths outside that directory (`~`, absolute paths, `..`) are allowed only in
machine-local `brainpick.local.toml` or via the `BRAINPICK_AGENT_PERSONA`
environment variable.

See also [agent.instructions](agent-instructions.md) and
[Config layering and precedence](layering.md). Back to
[Configuration reference](../../reference-config.md).
