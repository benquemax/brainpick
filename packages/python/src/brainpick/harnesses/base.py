"""Leaf types and helpers for modular harness adapters (zero internal imports)."""
from __future__ import annotations

import shlex
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Mapping


@dataclass(frozen=True)
class HostConfigSpec:
    """How `brainpick register --from-hosts` reads one harness's MCP config."""

    host_name: str
    display_path: str
    config_paths: Callable[[Path, Mapping[str, str]], list[Path]]
    format: str = "mcpServers"  # "mcpServers" | "opencode" | "codex"


@dataclass(frozen=True)
class HarnessAdapter:
    """Self-contained integration descriptor for one agent harness."""

    name: str
    label: str
    default_skills_dir: Path | None
    dry_run_summary: str
    render_instructions: Callable[[Path, list[str], bool], str]
    host_config: HostConfigSpec | None = None

    @property
    def skill_destination(self) -> Path | None:
        if self.default_skills_dir is None:
            return None
        return self.default_skills_dir / "brainpick" / "SKILL.md"


def indent(text: str, prefix: str = "    ") -> str:
    return "\n".join(prefix + line for line in text.splitlines())


def shell_quote(value: str | Path) -> str:
    return shlex.quote(str(value))
