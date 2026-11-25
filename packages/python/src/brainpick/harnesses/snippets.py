"""Shared MCP configuration snippet builder (leaf module — never imports scaffold)."""
from __future__ import annotations

import json
from pathlib import Path

from brainpick.harnesses.base import indent


def render_mcp_snippets(bundle: Path, base_command: list[str], dev_hint: bool = False) -> str:
    command = [*base_command, "mcp", "--root", str(bundle)]
    generic = {"mcpServers": {"brainpick": {"command": command[0], "args": command[1:]}}}
    opencode = {"mcp": {"brainpick": {"type": "local", "command": command, "enabled": True}}}
    parts = [
        "Hand these keys to your agents:",
        "",
        "  Claude Code",
        f"    claude mcp add brainpick -- {' '.join(command)}",
        "",
        "  any MCP host (stdio JSON)",
        indent(json.dumps(generic, indent=2)),
        "",
        "  opencode (opencode.json)",
        indent(json.dumps(opencode, indent=2)),
    ]
    if dev_hint:
        parts += ["", f"  ○ once published this shrinks to: uvx brainpick mcp --root {bundle}"]
    parts += [
        "",
        "  Several brains? Register each once and drop --root (spec/75):",
        f"    brainpick register {bundle}          # this one",
        "    brainpick register ~/brain --user   # your personal brain (scope 'me')",
        f"    claude mcp add brainpick --scope user -- {' '.join([*base_command, 'mcp'])}",
        "  One entry fronts every registered brain plus the project you're in.",
    ]
    return "\n".join(parts)
