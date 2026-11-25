"""DeepSeek Harness (dsh) adapter."""
from __future__ import annotations

import json
from pathlib import Path

from brainpick.agent_prompt import load_agent_prompt_files
from brainpick.harnesses.base import HarnessAdapter


def render_dsh_snippet(root: Path, base_command: list[str], _dev_hint: bool = False) -> str:
    """Wire brainpick into DeepSeek Harness (dsh) via @deepseek-ai/dsh-mcp-client."""
    command = [*base_command, "mcp", "--root", str(root)]
    entry = (
        "    - id: mcp-brainpick\n"
        "      name: '@deepseek-ai/dsh-mcp-client'\n"
        "      config:\n"
        "        serverName: brainpick\n"
        "        transport: stdio\n"
        f"        command: {command[0]}\n"
        f"        args: {json.dumps(command[1:])}\n"
        "        failOnStartupError: false"
    )
    parts = [
        "Wire brainpick into DeepSeek Harness (dsh):",
        "",
        "  Add this insert entry to your web profile's cordis.patch.yml",
        "  (~/.dsh/profiles/web/cordis.patch.yml), then restart the service",
        "  (e.g. systemctl --user restart dsh.service) and hard-refresh:",
        "",
        "  - insert:",
        entry,
        "",
        "  Federated (one row for your cortex + every registered implant): drop --root from args.",
        "  Tools then surface as mcp__brainpick__brain_* — brain_overview first,",
        "  then brain_search / brain_read / brain_neighbors.",
    ]
    prompt_files = load_agent_prompt_files(root)
    if prompt_files:
        parts += [
            "",
            "  Always-on [agent] persona/instructions (injected via MCP instructions, or mount/symlink into your dsh prompt):",
            *(f"    {item.role}: {item.path}" for item in prompt_files),
        ]
    return "\n".join(parts)


ADAPTER = HarnessAdapter(
    name="dsh",
    label="DeepSeek Harness (dsh)",
    # dsh loads Agent Skills from the same .claude/skills convention as Claude Code.
    default_skills_dir=Path(".claude") / "skills",
    dry_run_summary="print the cordis.patch.yml insert for @deepseek-ai/dsh-mcp-client",
    render_instructions=render_dsh_snippet,
)
