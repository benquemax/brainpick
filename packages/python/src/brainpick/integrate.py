"""`brainpick integrate <target>`: meet agents where they live.

Every agent harness is registered as a self-contained module under
`brainpick.harnesses` (claude-code, claude-desktop, opencode, dsh, antigravity);
`agents-md` is the harness-agnostic report + ritual target.

Every target also installs the brain ritual block (spec/20) into AGENTS.md when
one exists — pull and compile first, consult before grepping, record while
working, commit and push last — directly below the report block; `agents-md`
creates the file so the ritual always lands.

The shipped Agent Skill (integrations/skill/SKILL.md, canonical) and the ritual
(integrations/ritual/RITUAL.md) ride inside the package; parity tests assert the
shipped copies are byte-identical to the canonicals.
"""
from __future__ import annotations

import json
import os
import posixpath
import re
from pathlib import Path

import yaml

from brainpick.compile.pipeline import run_compile
from brainpick.compile.t1 import REPORT_BEGIN_PREFIX, REPORT_END_MARKER
from brainpick.config import resolve_bundle
from brainpick.detect import find_repo_root
from brainpick.harnesses import HARNESSES, HarnessAdapter, get_harness
from brainpick.scaffold import _Voice, _package_project_dir, brainpick_command

TARGETS: tuple[str, ...] = (*HARNESSES.keys(), "agents-md")
HENXELS_BEGIN = "<!-- henxels:begin -->"

# harness -> where its Agent Skill lands, relative to the repo root
SKILL_DESTINATIONS: dict[str, Path] = {
    name: dest
    for name, adapter in HARNESSES.items()
    if (dest := adapter.skill_destination) is not None
}

_MINIMAL_AGENTS = "# AGENTS.md\n\nWorking notes for agents in this repository.\n"

# The brain ritual block (spec/20 *The brain ritual block*): static text, versioned
# by the canonical itself, installed by every integrate target, never generated.
RITUAL_VERSION = 3
RITUAL_BEGIN_PREFIX = "<!-- brainpick:begin ritual (v"
RITUAL_END_MARKER = "<!-- brainpick:end ritual -->"
_RITUAL_BLOCK = re.compile(
    re.escape(RITUAL_BEGIN_PREFIX) + r"(\d+)\) -->\n.*?" + re.escape(RITUAL_END_MARKER),
    re.S,
)
_REPORT_PLACEHOLDER = (
    f"{REPORT_BEGIN_PREFIX}pending) -->\n"
    "_brainpick fills this block on the next `brainpick compile`._\n"
    f"{REPORT_END_MARKER}"
)


def skill_path() -> Path:
    """The shipped Agent Skill: the package copy first (installed wheels), then
    the repo-root canonical (dev checkout)."""
    packaged = Path(__file__).resolve().parent / "_skill" / "SKILL.md"
    if packaged.is_file():
        return packaged
    return Path(__file__).resolve().parents[4] / "integrations" / "skill" / "SKILL.md"


def skill_text() -> str:
    return skill_path().read_text(encoding="utf-8")


def ritual_path() -> Path:
    """The shipped ritual text: the package copy first, then the repo-root canonical."""
    packaged = Path(__file__).resolve().parent / "_ritual" / "RITUAL.md"
    if packaged.is_file():
        return packaged
    return Path(__file__).resolve().parents[4] / "integrations" / "ritual" / "RITUAL.md"


def render_ritual_block() -> str:
    """The fenced block exactly as it lands in AGENTS.md (conformance class `ritual`)."""
    body = ritual_path().read_text(encoding="utf-8").strip("\n")
    return f"{RITUAL_BEGIN_PREFIX}{RITUAL_VERSION}) -->\n{body}\n{RITUAL_END_MARKER}\n"


def ritual_version_in(text: str) -> int | None:
    """The version of the ritual block `text` carries, or None when it has none."""
    m = _RITUAL_BLOCK.search(text)
    return int(m.group(1)) if m else None


def install_ritual(text: str) -> str:
    """Install (or refresh) the ritual block: directly below the report block when
    there is one, else where the report would go (above henxels, else at the end).
    An older version is replaced in place; the current one is left untouched."""
    block = render_ritual_block().rstrip("\n")
    m = _RITUAL_BLOCK.search(text)
    if m:
        if int(m.group(1)) >= RITUAL_VERSION:
            return text
        return text[: m.start()] + block + text[m.end():]
    end = text.find(REPORT_END_MARKER)
    if end != -1:
        after = end + len(REPORT_END_MARKER)
        rest = text[after:]
        return text[:after] + "\n\n" + block + ("\n" + rest if rest.strip("\n") else "\n")
    idx = text.find(HENXELS_BEGIN)
    if idx != -1:
        return text[:idx].rstrip("\n") + "\n\n" + block + "\n\n" + text[idx:]
    return text.rstrip("\n") + "\n\n" + block + "\n"


def _install_ritual_into(voice: _Voice, repo: Path, dry_run: bool, create: bool) -> str | None:
    """Apply the ritual to the repo's AGENTS.md; returns the text to write (None when
    nothing is to be written). Harness targets never create the file — `agents-md` does."""
    agents = repo / "AGENTS.md"
    if not agents.is_file():
        if not create:
            voice.line("○", f"ritual: no AGENTS.md at {repo} — run `brainpick integrate agents-md` to create one")
            return None
        text = _MINIMAL_AGENTS
    else:
        text = agents.read_text(encoding="utf-8")
    have = ritual_version_in(text)
    if dry_run:
        if have is None:
            voice.step(f"• install the brain ritual block (v{RITUAL_VERSION}) in {agents}")
        elif have < RITUAL_VERSION:
            voice.step(f"• refresh the brain ritual block v{have} → v{RITUAL_VERSION} in {agents}")
        return None
    out = install_ritual(text)
    if have is None:
        voice.line("✓", f"ritual: installed (v{RITUAL_VERSION}) in {agents} — pull first, push last")
    elif have < RITUAL_VERSION:
        voice.line("✓", f"ritual: refreshed v{have} → v{RITUAL_VERSION} in {agents}")
    else:
        voice.line("○", f"ritual: already current (v{RITUAL_VERSION}) in {agents}")
    return out


def _ritual_for_harness(voice: _Voice, repo: Path, dry_run: bool) -> None:
    out = _install_ritual_into(voice, repo, dry_run, create=False)
    if out is not None:
        (repo / "AGENTS.md").write_text(out, encoding="utf-8")


_STUB_TEMPLATE = """---
{frontmatter}
---

# {title}

This skill lives in the brain at `{path}`. Read it there before acting —
`brain_read {path}` (MCP) or `brainpick read {path}` (CLI) — the brain
copy is canonical and carries its prerequisites and tools.

- Prerequisites: {prerequisites}
- Tools: {tools}
"""

_STUB_MARK = "This skill lives in the brain at"


def render_skill_stub(skill: dict) -> str:
    """The pointer stub for one exported skill (spec/85 *Exported skills*): the
    harness loads it on its trigger, the brain stays canonical."""
    name = posixpath.splitext(posixpath.basename(skill["path"]))[0]
    description = " ".join((skill.get("description") or "").split()) or skill["title"]
    frontmatter = yaml.safe_dump({"name": name, "description": description},
                                 allow_unicode=True, width=10**9, sort_keys=False).rstrip("\n")
    return _STUB_TEMPLATE.format(
        frontmatter=frontmatter, title=skill["title"], path=skill["path"],
        prerequisites=", ".join(skill.get("depends_on") or []) or "none",
        tools=", ".join(skill.get("tools") or []) or "none",
    )


def exported_skill_stubs(root: Path) -> list[dict]:
    """The skills that declare `export: agent-skill`, from the compiled
    t1/skills.json (path order) — empty when the bundle is uncompiled or a wiki.
    `root` is the BUNDLE dir (where `.brainpick` lives), not the config root."""
    artifact = Path(root) / ".brainpick" / "t1" / "skills.json"
    try:
        data = json.loads(artifact.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return [s for s in data.get("skills", []) if "agent-skill" in (s.get("export") or [])]


_BRAINPICK_SKILL_PREFIX = "---\nname: brainpick\n"
_EPHEMERAL_CACHE_MARKERS = ("uv/archive-v0", "_npx", "npm-cache")


def _looks_ephemeral(path: Path) -> bool:
    posix = path.as_posix()
    return any(marker in posix for marker in _EPHEMERAL_CACHE_MARKERS)


def _write_stubs(voice: _Voice, root: Path, skills_dir: Path, dry_run: bool) -> None:
    bundle, _ = resolve_bundle(root)
    for skill in exported_skill_stubs(bundle):
        name = posixpath.splitext(posixpath.basename(skill["path"]))[0]
        if name == "brainpick":
            voice.line("!", f"exported skill {skill['path']} skipped — its stub would shadow "
                            "the brainpick skill; rename the doc")
            continue
        dest = skills_dir / name / "SKILL.md"
        if dry_run:
            voice.step(f"• write the exported skill stub {dest}")
            continue
        if dest.is_symlink():
            voice.line("!", f"exported skill {skill['path']} skipped — {dest} is a symlink "
                            "(not managed by brainpick); delete it to let brainpick manage it")
            continue
        if dest.is_dir():
            voice.line("!", f"exported skill {skill['path']} skipped — {dest} is a directory; "
                            "delete it to let brainpick manage it")
            continue
        existed = dest.is_file()
        if existed and _STUB_MARK not in dest.read_text(encoding="utf-8", errors="replace"):
            voice.line("!", f"exported skill {skill['path']} skipped — {dest} was not written by "
                            "brainpick; delete it to let brainpick manage it")
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(render_skill_stub(skill), encoding="utf-8")
        voice.line("✓", f"exported skill: {'updated' if existed else 'wrote'} {dest} → {skill['path']}")


def _install_skill(voice: _Voice, skills_dir: Path, dry_run: bool, symlink: bool = False) -> tuple[Path, str]:
    """Install the brainpick SKILL.md (copy or symlink).

    Returns (dest, status) where status ∈ {"ok", "skipped", "error"}.
    Never overwrites a hand-written non-brainpick file or unlinks a directory.
    """
    dest = skills_dir / "brainpick" / "SKILL.md"
    is_link = dest.is_symlink()
    is_dir = dest.is_dir() and not is_link
    is_file = dest.is_file() and not is_link
    existed = is_link or is_file

    if is_dir:
        voice.line("✗", f"skill: {dest} is a directory — remove it before integrating")
        return dest, "error"

    if is_file:
        try:
            existing_text = dest.read_text(encoding="utf-8", errors="replace")
        except OSError:
            existing_text = ""
        if not existing_text.startswith(_BRAINPICK_SKILL_PREFIX):
            voice.line("!", f"skill: skipped {dest} — not written by brainpick; "
                            "delete it to let brainpick manage it")
            return dest, "skipped"

    if symlink:
        src = skill_path()
        if _looks_ephemeral(src):
            voice.line("!", f"skill: {src} looks like an ephemeral package cache — "
                            "the symlink may break when the cache is evicted (re-run without --link to copy)")
        if dry_run:
            voice.line("✓", f"skill: would link {dest}")
            return dest, "ok"
        try:
            dest.parent.mkdir(parents=True, exist_ok=True)
            if existed:
                dest.unlink()
            dest.symlink_to(src)
        except OSError as error:
            voice.line("✗", f"skill: could not create symlink {dest} → {src} ({error}) — "
                            "re-run without --link to copy, or enable Developer Mode on Windows")
            return dest, "error"
        voice.line("✓", f"skill: {'relinked' if existed else 'linked'} {dest}")
        return dest, "ok"

    if dry_run:
        voice.line("✓", f"skill: would write {dest}")
        return dest, "ok"
    dest.parent.mkdir(parents=True, exist_ok=True)
    if is_link:
        dest.unlink()
    dest.write_text(skill_text(), encoding="utf-8")
    voice.line("✓", f"skill: {'updated' if existed else 'wrote'} {dest}")
    return dest, "ok"


def _insert_report_markers(text: str) -> str:
    """Install the report markers above the henxels digest block when one exists,
    else at the end — never disturbing hand-written content."""
    if REPORT_BEGIN_PREFIX in text:
        return text
    idx = text.find(HENXELS_BEGIN)
    if idx != -1:
        return text[:idx].rstrip("\n") + "\n\n" + _REPORT_PLACEHOLDER + "\n\n" + text[idx:]
    return text.rstrip("\n") + "\n\n" + _REPORT_PLACEHOLDER + "\n"


def _integrate_harness(
    adapter: HarnessAdapter,
    voice: _Voice,
    root: Path,
    repo: Path,
    dry_run: bool,
    skills_dir: Path | None,
    symlink: bool,
) -> int:
    resolved_skills = skills_dir or (repo / adapter.default_skills_dir if adapter.default_skills_dir else None)
    if symlink and resolved_skills is None:
        voice.line("!", f"--link has no effect for {adapter.name} without --target DIR")
    if resolved_skills is not None:
        _, status = _install_skill(voice, resolved_skills, dry_run, symlink=symlink)
        if status == "error":
            return 1
        _write_stubs(voice, root, resolved_skills, dry_run)
    _ritual_for_harness(voice, repo, dry_run)
    if dry_run:
        voice.step(f"• {adapter.dry_run_summary}")
        return 0
    voice.raw()
    voice.raw(adapter.render_instructions(root, brainpick_command(), _package_project_dir() is not None))
    return 0


def _integrate_agents_md(voice: _Voice, root: Path, repo: Path, dry_run: bool) -> int:
    agents = repo / "AGENTS.md"
    existed = agents.is_file()
    has_markers = existed and REPORT_BEGIN_PREFIX in agents.read_text(encoding="utf-8")

    if dry_run:
        if not existed:
            voice.step(f"• create a minimal {agents}")
        if not has_markers:
            voice.step(f"• install the brain-report markers in {agents}")
        _install_ritual_into(voice, repo, dry_run=True, create=True)
        voice.step(f"• compile {root} so the report block fills")
        return 0

    text = agents.read_text(encoding="utf-8") if existed else _MINIMAL_AGENTS
    if not existed:
        voice.line("✓", f"AGENTS.md: created {agents}")
    if REPORT_BEGIN_PREFIX not in text:
        text = _insert_report_markers(text)
        voice.line("✓", f"report: markers installed in {agents}")
    else:
        voice.line("○", f"report: markers already in {agents}")
    agents.write_text(text, encoding="utf-8")
    ritual = _install_ritual_into(voice, repo, dry_run=False, create=True)
    if ritual is not None:
        agents.write_text(ritual, encoding="utf-8")

    result = run_compile(root)
    voice.line("✓", f"compiled: the report block is filled (seq {result.seq})")
    voice.step(f"read it back: sed -n '/brainpick:begin report/,/brainpick:end report/p' {agents}")
    return 0


def run_integrate(
    target: str,
    root: str | Path,
    dry_run: bool = False,
    skills_dir: str | Path | None = None,
    symlink: bool = False,
) -> int:
    """`skills_dir` (CLI `--target`) overrides where `<name>/SKILL.md` lands for
    harness targets; `symlink` (CLI `--link`) symlinks SKILL.md instead of copying."""
    if target not in TARGETS:
        print(f"unknown target {target!r}; choose from {', '.join(TARGETS)}")
        return 1
    if (skills_dir or symlink) and target == "agents-md":
        print("--target/--link do not apply to agents-md (agents-md writes no skills)")
        return 1
    voice = _Voice(os.environ)
    voice.banner()
    root = Path(root).resolve()
    skills_dir = Path(skills_dir).expanduser().resolve() if skills_dir else None
    if not root.is_dir():
        voice.line("✗", f"{root} is not a directory")
        return 1
    repo = find_repo_root(root) or root
    voice.line("○", f"repo root: {repo}" + ("" if repo != root else " (the bundle is its own repo)"))
    if dry_run:
        voice.raw()
        voice.raw(f"dry run — nothing written. integrate {target} would:")

    adapter = get_harness(target)
    if adapter is not None:
        return _integrate_harness(adapter, voice, root, repo, dry_run, skills_dir, symlink)
    return _integrate_agents_md(voice, root, repo, dry_run)
