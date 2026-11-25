"""Antigravity harness adapter."""
from __future__ import annotations

import json
import re
from pathlib import Path

from brainpick.agent_prompt import load_agent_prompt_files
from brainpick.harnesses.base import HarnessAdapter, HostConfigSpec, indent, shell_quote

_SLUG = re.compile(r"[^a-z0-9]+")


def _rule_prefix(root: Path) -> str:
    return _SLUG.sub("-", root.name.lower()).strip("-") or "brainpick"


def antigravity_hooks_fragment() -> str:
    """Antigravity hooks.json fragment using its camelCase JSON contract."""
    session_json = json.dumps({
        "injectSteps": [{
            "systemMessage": {
                "systemMessage": (
                    "Consult the brainpick MCP tools (brain_overview, brain_search, brain_read) "
                    "before grepping files or answering from memory."
                ),
            }
        }]
    }, separators=(",", ":"))
    pretool_json = json.dumps({
        "decision": "allow",
        "reason": "brainpick: consult brain_search before grepping",
    }, separators=(",", ":"))
    fragment = {
        "brainpick": {
            "SessionStart": [
                {
                    "type": "command",
                    "command": f"printf '%s\\n' '{session_json}'",
                }
            ],
            "PreToolUse": [
                {
                    "matcher": "grep_search|find_by_name",
                    "hooks": [
                        {
                            "type": "command",
                            "command": f"printf '%s\\n' '{pretool_json}'",
                        }
                    ],
                }
            ],
        }
    }
    return json.dumps(fragment, indent=2)


def render_instructions(root: Path, base_command: list[str], _dev_hint: bool = False) -> str:
    federated = [*base_command, "mcp"]
    single = [*base_command, "mcp", "--root", str(root)]
    fed_cfg = {"mcpServers": {"brainpick": {"command": federated[0], "args": federated[1:]}}}
    single_cfg = {"mcpServers": {"brainpick": {"command": single[0], "args": single[1:]}}}
    parts = [
        "Wire brainpick into Antigravity (~/.gemini/config/mcp_config.json):",
        "",
        "  Federated (recommended — fronts cortex + every registered implant + active workspace):",
        f"    brainpick register --implant {shell_quote(root)}",
        indent(json.dumps(fed_cfg, indent=2)),
        "",
        "  Single bundle:",
        indent(json.dumps(single_cfg, indent=2)),
        "",
        "  Tip: Antigravity often omits ~/.local/bin from PATH — use the full path to `brainpick`.",
        "  Prefer a symlink over copying the global skill (for stable local installs):",
        f"    brainpick integrate antigravity --root {shell_quote(root)} --target ~/.gemini/config/skills --link",
        "",
        "  Optional lifecycle hooks (~/.gemini/config/hooks.json or .agents/hooks.json):",
        indent(antigravity_hooks_fragment()),
        "",
        "  Native plugin bundle: see integrations/antigravity/ in the brainpick repository.",
    ]
    prompt_files = load_agent_prompt_files(root)
    if prompt_files:
        prefix = _rule_prefix(root)
        parts += [
            "",
            "  Always-on [agent] persona/instructions (config-level, not indexed):",
            "    MCP instructions carry these automatically; to also mount as always-on rules:",
            *(
                f"    ln -sfn {shell_quote(item.path)} ~/.gemini/config/rules/{shell_quote(f'{prefix}-{item.path.name}')}"
                for item in prompt_files
            ),
        ]
    return "\n".join(parts)


ADAPTER = HarnessAdapter(
    name="antigravity",
    label="Antigravity",
    default_skills_dir=Path(".agents") / "skills",
    dry_run_summary="print the Antigravity mcp_config.json and hooks.json snippets",
    render_instructions=render_instructions,
    host_config=HostConfigSpec(
        host_name="antigravity",
        display_path="~/.gemini/config/mcp_config.json",
        config_paths=lambda home, _env: [home / ".gemini" / "config" / "mcp_config.json"],
        format="mcpServers",
    ),
)
