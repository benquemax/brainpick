"""OpenCode harness adapter."""
from __future__ import annotations

import json
from pathlib import Path

from brainpick.agent_prompt import load_agent_prompt_files
from brainpick.harnesses.base import HarnessAdapter, HostConfigSpec
from brainpick.harnesses.snippets import render_mcp_snippets


def render_instructions(root: Path, base_command: list[str], dev_hint: bool = False) -> str:
    parts = [
        "Add the MCP server to opencode.json (merging JSON is left to you):",
        "",
        render_mcp_snippets(root, base_command, dev_hint=dev_hint),
    ]
    prompt_files = load_agent_prompt_files(root)
    if prompt_files:
        inc = {"instructions": [str(item.path) for item in prompt_files]}
        parts += [
            "",
            "Always-on [agent] persona/instructions — merge into opencode.json:",
            json.dumps(inc, indent=2),
        ]
    return "\n".join(parts)


ADAPTER = HarnessAdapter(
    name="opencode",
    label="OpenCode",
    default_skills_dir=Path(".opencode") / "skills",
    dry_run_summary="print the opencode.json MCP snippet",
    render_instructions=render_instructions,
    host_config=HostConfigSpec(
        host_name="opencode",
        display_path="opencode.json",
        config_paths=lambda home, _env: [home / ".config" / "opencode" / "opencode.json"],
        format="opencode",
    ),
)
