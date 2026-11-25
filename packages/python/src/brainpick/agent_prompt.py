"""Config-level agent persona and always-on instructions (`[agent]`).

These files are pure configuration — never compiled, indexed, or vectorized —
and are injected into agent sessions via MCP `instructions` and each harness
adapter's native rules/include mechanism. Absent files are silently skipped.

Security boundary (spec/80): paths declared in shared, committed `brainpick.toml`
are strictly confined inside `config_root` (no `~`, absolute paths, `..` traversal,
or symlinks escaping `config_root`). External paths are only permitted when set in
machine-local `brainpick.local.toml` or `BRAINPICK_AGENT_*` environment variables.
"""
from __future__ import annotations

import os
import sys
import warnings
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping

if sys.version_info >= (3, 11):
    import tomllib
else:  # pragma: no cover - Python 3.10
    import tomli as tomllib

from brainpick.config import LOCAL_CONFIG_FILE, Config, load_config


@dataclass(frozen=True)
class AgentPromptFile:
    role: str          # "persona" | "instructions"
    configured: str    # value as written in config
    path: Path         # resolved absolute path on disk
    content: str       # stripped UTF-8 body


def _expand_tilde(raw: str, env: Mapping[str, str]) -> str:
    home = env.get("HOME")
    if not home:
        return os.path.expanduser(raw)
    if raw == "~":
        return home
    if raw.startswith("~/") or raw.startswith("~\\"):
        return str(Path(home) / raw[2:])
    return raw


def _is_trusted_source(config_root: Path, role: str, env: Mapping[str, str]) -> bool:
    """True when `[agent] <role>` comes from machine-local config or env, not shared brainpick.toml."""
    if env.get(f"BRAINPICK_AGENT_{role.upper()}") is not None:
        return True
    local_path = config_root / LOCAL_CONFIG_FILE
    if not local_path.is_file():
        return False
    try:
        data = tomllib.loads(local_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, tomllib.TOMLDecodeError):
        return False
    agent = data.get("agent")
    return isinstance(agent, dict) and role in agent


def _resolve_path(
    config_root: Path,
    raw: str,
    role: str,
    env: Mapping[str, str],
    *,
    warn_on_escape: bool = True,
) -> Path | None:
    cleaned = raw.strip()
    if not cleaned:
        return None
    trusted = _is_trusted_source(config_root, role, env)
    root_real = config_root.resolve()

    if not trusted:
        if cleaned == "~" or cleaned.startswith("~/") or cleaned.startswith("~\\") or Path(cleaned).is_absolute():
            if warn_on_escape:
                warnings.warn(
                    f"[agent] {role} = {raw!r} in shared brainpick.toml points outside {root_real} — "
                    "ignored (move external paths to brainpick.local.toml or BRAINPICK_AGENT_*)",
                    stacklevel=3,
                )
            return None
        resolved = (root_real / cleaned).resolve()
        if not resolved.is_relative_to(root_real):
            if warn_on_escape:
                warnings.warn(
                    f"[agent] {role} = {raw!r} escapes {root_real} — "
                    "ignored (move external paths to brainpick.local.toml or BRAINPICK_AGENT_*)",
                    stacklevel=3,
                )
            return None
        return resolved

    expanded = Path(_expand_tilde(cleaned, env))
    if not expanded.is_absolute():
        expanded = root_real / expanded
    return expanded.resolve()


def infer_config_root(bundle_root: Path, config: Config) -> Path:
    """When `bundle_root` is a subdir pointed to by `../brainpick.toml`, return the
    config root above it; otherwise `bundle_root` itself."""
    bundle_root = bundle_root.resolve()
    rel = Path(config.bundle.root)
    if rel != Path(".") and not rel.is_absolute():
        parts = tuple(p for p in rel.parts if p != ".")
        if parts and len(bundle_root.parts) >= len(parts) and bundle_root.parts[-len(parts):] == parts:
            parent = bundle_root.parents[len(parts) - 1]
            if (parent / "brainpick.toml").is_file() or (parent / LOCAL_CONFIG_FILE).is_file():
                return parent
    return bundle_root


def resolve_agent_prompt_files(
    config_root: Path,
    config: Config,
    env: Mapping[str, str] | None = None,
) -> list[AgentPromptFile]:
    """Return existing, non-empty `[agent]` files in order: persona, then instructions."""
    env = os.environ if env is None else env
    config_root = Path(config_root).resolve()
    found: list[AgentPromptFile] = []
    for role, raw in (("persona", config.agent.persona), ("instructions", config.agent.instructions)):
        resolved = _resolve_path(config_root, raw, role, env)
        if resolved is None or not resolved.is_file():
            continue
        try:
            text = resolved.read_text(encoding="utf-8").strip()
        except (OSError, UnicodeDecodeError):
            continue
        if text:
            found.append(AgentPromptFile(role=role, configured=raw, path=resolved, content=text))
    return found


def render_agent_prompt(
    config_root: Path,
    config: Config,
    env: Mapping[str, str] | None = None,
) -> str | None:
    """Concatenate existing `[agent]` files (persona first, then instructions), or None."""
    files = resolve_agent_prompt_files(config_root, config, env)
    if not files:
        return None
    return "\n\n".join(item.content for item in files)


def render_federated_agent_prompt(
    brains: list[tuple[Path, Config, bool, bool]],
    env: Mapping[str, str] | None = None,
) -> str | None:
    """Combine `[agent]` prompts across a federated set: cortex first, then `here` overlay
    (deduplicated by resolved file path). Each tuple is `(config_root, config, is_cortex, is_here)`."""
    ordered = [b for b in brains if b[2]] + [b for b in brains if b[3] and not b[2]]
    if not ordered:
        ordered = brains[:1]
    seen: set[Path] = set()
    parts: list[str] = []
    for config_root, config, _, _ in ordered:
        for item in resolve_agent_prompt_files(config_root, config, env):
            if item.path in seen:
                continue
            seen.add(item.path)
            parts.append(item.content)
    return "\n\n".join(parts) if parts else None


def agent_exclude_patterns(
    bundle_root: Path,
    config: Config,
    config_root: Path | None = None,
    env: Mapping[str, str] | None = None,
) -> list[str]:
    """Bundle-relative POSIX paths for any configured `[agent]` files inside `bundle_root`,
    so compile and timeline never index or vectorize them."""
    env = os.environ if env is None else env
    bundle_root = Path(bundle_root).resolve()
    cfg_root = Path(config_root).resolve() if config_root is not None else infer_config_root(bundle_root, config)
    patterns: list[str] = []
    for role, raw in (("persona", config.agent.persona), ("instructions", config.agent.instructions)):
        resolved = _resolve_path(cfg_root, raw, role, env, warn_on_escape=False)
        if resolved is None:
            continue
        try:
            rel = resolved.relative_to(bundle_root).as_posix()
        except ValueError:
            continue
        if rel not in patterns:
            patterns.append(rel)
    return patterns


def load_agent_prompt_files(root: Path, env: Mapping[str, str] | None = None) -> list[AgentPromptFile]:
    """Convenience helper for harness adapters given a config/bundle root."""
    root = Path(root).resolve()
    return resolve_agent_prompt_files(root, load_config(root, env), env)
