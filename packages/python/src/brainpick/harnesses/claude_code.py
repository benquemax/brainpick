"""Claude Code harness adapter."""
from __future__ import annotations

import json
from pathlib import Path

from brainpick.agent_prompt import load_agent_prompt_files
from brainpick.harnesses.base import HarnessAdapter, HostConfigSpec
from brainpick.harnesses.snippets import render_mcp_snippets


def graph_before_grep_hook() -> str:
    """Paste-able Claude Code PreToolUse fragment that nudges toward the brain before grepping."""
    fragment = {
        "hooks": {
            "PreToolUse": [
                {
                    "matcher": "Grep|Glob",
                    "hooks": [
                        {
                            "type": "command",
                            "command": (
                                "echo 'brainpick: consult the brain first — brain_search "
                                "or `brainpick search` before grepping' >&2"
                            ),
                        }
                    ],
                }
            ]
        }
    }
    return json.dumps(fragment, indent=2)


def render_instructions(root: Path, base_command: list[str], dev_hint: bool = False) -> str:
    parts = [
        "Paste into .claude/settings.json (settings are never edited for you):",
        "",
        graph_before_grep_hook(),
        "",
        render_mcp_snippets(root, base_command, dev_hint=dev_hint),
    ]
    prompt_files = load_agent_prompt_files(root)
    if prompt_files:
        parts += [
            "",
            "Always-on [agent] persona/instructions — import into ~/.claude/CLAUDE.md (or project CLAUDE.md):",
            *(f"  @{item.path}" for item in prompt_files),
        ]
    return "\n".join(parts)


ADAPTER = HarnessAdapter(
    name="claude-code",
    label="Claude Code",
    default_skills_dir=Path(".claude") / "skills",
    dry_run_summary="print the graph-before-grep PreToolUse hook and the `claude mcp add` snippet",
    render_instructions=render_instructions,
    host_config=HostConfigSpec(
        host_name="claude-code",
        display_path="~/.claude.json",
        config_paths=lambda home, _env: [home / ".claude.json"],
        format="mcpServers",
    ),
)
