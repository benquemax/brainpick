"""Claude Desktop harness adapter."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Mapping

from brainpick.agent_prompt import load_agent_prompt_files
from brainpick.harnesses.base import HarnessAdapter, HostConfigSpec, indent


def _claude_desktop_paths(home: Path, env: Mapping[str, str]) -> list[Path]:
    paths = [
        home / ".config" / "Claude" / "claude_desktop_config.json",
        home / "Library" / "Application Support" / "Claude" / "claude_desktop_config.json",
    ]
    appdata = env.get("APPDATA")
    if appdata:
        paths.append(Path(appdata) / "Claude" / "claude_desktop_config.json")
    else:
        paths.append(home / "AppData" / "Roaming" / "Claude" / "claude_desktop_config.json")
    return paths


def render_instructions(root: Path, base_command: list[str], _dev_hint: bool = False) -> str:
    single = [*base_command, "mcp", "--root", str(root)]
    federated = [*base_command, "mcp"]
    single_cfg = {"mcpServers": {"brainpick": {"command": single[0], "args": single[1:]}}}
    fed_cfg = {"mcpServers": {"brainpick": {"command": federated[0], "args": federated[1:]}}}
    parts = [
        "Add to claude_desktop_config.json (settings are never edited for you):",
        "  Linux:   ~/.config/Claude/claude_desktop_config.json",
        "  macOS:   ~/Library/Application Support/Claude/claude_desktop_config.json",
        "  Windows: %APPDATA%\\Claude\\claude_desktop_config.json",
        "",
        "  Single bundle:",
        indent(json.dumps(single_cfg, indent=2)),
        "",
        "  Federated (recommended — fronts your cortex + every registered implant):",
        f"    brainpick register {root}",
        indent(json.dumps(fed_cfg, indent=2)),
        "",
        "  Tip: GUI apps often omit ~/.local/bin from PATH — use the full path to `brainpick` if needed.",
    ]
    prompt_files = load_agent_prompt_files(root)
    if prompt_files:
        names = ", ".join(item.configured for item in prompt_files)
        parts += [
            "",
            f"  Always-on [agent] files ({names}) are injected automatically via MCP instructions on connect.",
        ]
    return "\n".join(parts)


ADAPTER = HarnessAdapter(
    name="claude-desktop",
    label="Claude Desktop",
    default_skills_dir=None,
    dry_run_summary="print the claude_desktop_config.json MCP snippet",
    render_instructions=render_instructions,
    host_config=HostConfigSpec(
        host_name="claude-desktop",
        display_path="claude_desktop_config.json",
        config_paths=_claude_desktop_paths,
        format="mcpServers",
    ),
)
