"""Modular harness adapters — one small module per agent host, zero circular imports.

Adding a new harness means adding one module here and registering it in
`HARNESSES` — `integrate.py`, `federation.py`, and `cli.py` derive targets and
host configs dynamically from this registry.
"""
from __future__ import annotations

from brainpick.harnesses.antigravity import ADAPTER as ANTIGRAVITY
from brainpick.harnesses.base import HarnessAdapter, HostConfigSpec
from brainpick.harnesses.claude_code import ADAPTER as CLAUDE_CODE
from brainpick.harnesses.claude_desktop import ADAPTER as CLAUDE_DESKTOP
from brainpick.harnesses.dsh import ADAPTER as DSH
from brainpick.harnesses.opencode import ADAPTER as OPENCODE

HARNESSES: dict[str, HarnessAdapter] = {
    adapter.name: adapter
    for adapter in (CLAUDE_CODE, CLAUDE_DESKTOP, OPENCODE, DSH, ANTIGRAVITY)
}

# Host configs scanned by `register --from-hosts` for hosts without an integrate target yet.
_EXTRA_HOST_CONFIGS: tuple[HostConfigSpec, ...] = (
    HostConfigSpec(
        "codex",
        "~/.codex/config.toml",
        lambda home, _env: [home / ".codex" / "config.toml"],
        format="codex",
    ),
    HostConfigSpec(
        "cursor",
        "~/.cursor/mcp.json",
        lambda home, _env: [home / ".cursor" / "mcp.json"],
        format="mcpServers",
    ),
)


def get_harness(name: str) -> HarnessAdapter | None:
    return HARNESSES.get(name)


def host_config_specs() -> list[HostConfigSpec]:
    """Every host config scanned by `brainpick register --from-hosts`, in discovery order."""
    specs = [h.host_config for h in HARNESSES.values() if h.host_config is not None]
    return [*specs, *_EXTRA_HOST_CONFIGS]


def host_config_labels() -> str:
    """Human-readable summary of every scanned host config path."""
    labels = [spec.display_path for spec in host_config_specs()]
    if len(labels) <= 1:
        return "".join(labels)
    return ", ".join(labels[:-1]) + f" or {labels[-1]}"


__all__ = [
    "HARNESSES",
    "HarnessAdapter",
    "HostConfigSpec",
    "get_harness",
    "host_config_labels",
    "host_config_specs",
]
