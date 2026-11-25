"""The compile pipeline (spec/10): scan → T1 → T2 → artifacts, hash-incremental,
byte-stable on no-ops, delta-emitting on change."""
from __future__ import annotations

import json
import logging
import os
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from brainpick import SPEC_VERSION, __version__
from brainpick.releases import load_ledger, whats_new as _whats_new
from brainpick.update import check_for_update
from brainpick.compile.t1 import (
    apply_index_section,
    apply_report_section,
    build_docs_records,
    build_graph,
    render_index_block,
    render_report_block,
    report_block_owner,
)
from brainpick.compile.similarity_gaps import run_similarity_gaps_stage, similarity_gaps_gate
from brainpick.compile.skills import (
    build_skills,
    dependency_cycles,
    render_skilltree,
    skilltree_path,
)
from brainpick.compile.conventions import build_conventions
from brainpick.compile.todos import build_todos
from brainpick.compile.t2 import build_chunks, run_t2_stage, t2_gate
from brainpick.compile.t3 import run_t3_stage, t3_gate
from brainpick.config import Config, resolve_bundle
from brainpick.core.bundle import scan
from brainpick.core.canonical import canonical_json, canonical_jsonl
from brainpick.core.fs import atomic_write
from brainpick.deltas import diff_graphs
from brainpick.detect import find_repo_root
from brainpick.timeline import build_timeline

INDEX_FILE = "index.md"
_atomic_write = atomic_write  # the historical name; other modules import it from here
logger = logging.getLogger(__name__)


@dataclass
class CompileResult:
    changed: bool
    seq: int
    stats: dict
    delta: dict | None
    warnings: list[str] = field(default_factory=list)
    t3_summary: dict | None = None  # --sample preview counts, printed by the CLI
    update: dict | None = None  # spec/80: the new-version notice, when one is known
    whats_new: dict | None = None  # spec/80: the release-ledger notice, when one applies


@dataclass
class Freshness:
    fresh: bool
    reason: str


def _prospective_index(root: Path, docs) -> tuple[str, str | None]:
    """(what index.md should contain, what it contains now)."""
    block = render_index_block(docs)
    disk = _read_or_none(root / INDEX_FILE)
    return apply_index_section(disk, block), disk


def _read_or_none(path: Path) -> str | None:
    return path.read_text(encoding="utf-8") if path.is_file() else None


def _prospective_skilltree(root: Path, docs, config: Config) -> tuple[str | None, str, str | None]:
    """(where skilltree.md belongs, what it should contain, what it contains now)
    — a brain with skills gets a generated tree (spec/20); a wiki never does, and
    a brain that lost its last skill keeps whatever is on disk (path None)."""
    if not config.brain.is_brain:
        return None, "", None
    skills = build_skills(docs, root)
    rel = skilltree_path(skills)
    if rel is None:
        return None, "", None
    return rel, render_skilltree(skills, rel), _read_or_none(root / rel)


def _cycle_warnings(skills: dict) -> list[str]:
    return [f"skills: depends_on cycle — {' ↔ '.join(cycle)} (fix the frontmatter; the tree still renders)"
            for cycle in dependency_cycles(skills)]


def _similarity_gaps_for_report(bp: Path) -> list[dict] | None:
    """The report reads whatever is currently on disk (spec/45) — None (the
    section is omitted) when the artifact doesn't exist, its `pairs` list
    otherwise, even an empty one."""
    text = _read_or_none(bp / "t1" / "similarity-gaps.json")
    return None if text is None else json.loads(text)["pairs"]


def _refresh_report(root: Path, bp: Path, graph: dict, tiers: dict, skills: dict | None = None,
                    update: dict | None = None, whats_new: dict | None = None,
                    conventions: dict | None = None) -> None:
    """Refresh the opt-in AGENTS.md brain report (spec/20) wherever its markers
    already live — the bundle root, and the repo root above it when the bundle is
    a subdir. Never creates the file; writes only when the block actually changed,
    and only a block this bundle owns: one whose `Bundle root:` line names it, or
    the fresh placeholder (spec/20). Another bundle's block is left alone."""
    from brainpick.detect import find_repo_root

    candidates = [root]
    repo = find_repo_root(root)
    if repo is not None and repo != root:
        candidates.append(repo)

    similarity_gaps = _similarity_gaps_for_report(bp)
    seen: set[Path] = set()
    for base in candidates:
        agents = base / "AGENTS.md"
        resolved = agents.resolve()
        if resolved in seen:
            continue
        seen.add(resolved)
        existing = _read_or_none(agents)
        if existing is None:
            continue
        bundle_display = os.path.relpath(root, base).replace(os.sep, "/")
        owner = report_block_owner(existing)
        if owner is not None and owner != bundle_display:
            logger.warning("report: %s carries the report of another bundle (%s) — left alone; "
                           "this compile is %s", agents, owner, bundle_display)
            continue
        block = render_report_block(graph, tiers, bundle_display, similarity_gaps, skills=skills,
                                    update=update, whats_new=whats_new, conventions=conventions)
        updated = apply_report_section(existing, block)
        if updated is not None and updated != existing:
            _atomic_write(agents, updated.encode("utf-8"))


def _write_timeline(root: Path, config: Config, config_root: Path | None = None) -> None:
    """Advisory T1 artifact (spec/90): the bundle's git history distilled for the
    Time Machine. A git failure logs and skips the file — it never blocks T1, and
    it is not tracked as a normative manifest tier hash (git state is external)."""
    from brainpick.agent_prompt import agent_exclude_patterns

    try:
        repo_root = find_repo_root(root)
        excludes = (*config.bundle.exclude, *agent_exclude_patterns(root, config, config_root))
        timeline = build_timeline(
            root, repo_root,
            include_globs=tuple(config.bundle.include),
            excludes=excludes,
        )
    except Exception as error:  # never let git surprises break the compile
        logger.warning("timeline: skipped (%s)", error)
        return
    if timeline is None:
        return  # non-git bundle or unreadable history — the feature simply hides
    _atomic_write(root / ".brainpick" / "t1" / "timeline.json",
                  canonical_json(timeline).encode("utf-8"))


def _generator() -> dict:
    return {"impl": "python", "name": "brainpick", "version": __version__}


def _scan_bundle(root: Path, config: Config, config_root: Path | None = None):
    """The bundle as [bundle] include/exclude define it (spec/80) — the one scan
    every tier and the freshness check share, so an excluded file is invisible
    everywhere at once (raw material in a brain, say: greppable, never compiled).
    Configured `[agent]` persona/instructions files are excluded automatically."""
    from brainpick.agent_prompt import agent_exclude_patterns

    excludes = (*config.bundle.exclude, *agent_exclude_patterns(root, config, config_root))
    return scan(root, include=tuple(config.bundle.include), exclude=excludes)


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def run_compile(
    root: str | Path,
    full: bool = False,
    only: tuple[str, ...] | None = None,
    config: Config | None = None,
    sample: int | None = None,
    config_root: Path | None = None,
) -> CompileResult:
    # A caller handing in a config (serve, the watcher) already holds the bundle root;
    # a bare root is where the config lives, so honour its [bundle] root (spec/80).
    if config is None:
        cfg_root = Path(config_root).resolve() if config_root is not None else Path(root).resolve()
        root, config = resolve_bundle(root)
    else:
        cfg_root = Path(config_root).resolve() if config_root is not None else None
    root = Path(root)
    bp = root / ".brainpick"
    wanted = set(only) if only else {"t1", "t2", "t3"}
    if wanted == {"t2"}:
        return _compile_t2_only(root, bp, config)
    if wanted == {"t3"}:
        return _compile_t3_only(root, bp, config, full=full, sample=sample)

    warnings: list[str] = []
    docs = _scan_bundle(root, config, cfg_root)
    index_text, disk_index = _prospective_index(root, docs)
    index_changed = index_text != disk_index
    if index_changed:
        _atomic_write(root / INDEX_FILE, index_text.encode("utf-8"))
        docs = _scan_bundle(root, config, cfg_root)  # the bundle now includes the index as written
    # The generated skill tree (spec/20) is written like the index: before the
    # scan the artifacts derive from, so the manifest records it as written.
    tree_rel, tree_text, disk_tree = _prospective_skilltree(root, docs, config)
    tree_changed = tree_rel is not None and tree_text != disk_tree
    if tree_changed:
        _atomic_write(root / tree_rel, tree_text.encode("utf-8"))
        docs = _scan_bundle(root, config, cfg_root)

    graph = build_graph(docs)
    graph_text = canonical_json(graph)
    records = build_docs_records(docs)
    docs_text = canonical_jsonl(records)
    skills = build_skills(docs, root)
    skills_text = canonical_json(skills)
    warnings.extend(_cycle_warnings(skills))
    todos_text = canonical_json(build_todos(docs, root))
    conventions = build_conventions(docs)
    conventions_text = canonical_json(conventions)

    old_manifest_text = _read_or_none(bp / "manifest.json")
    old_manifest = json.loads(old_manifest_text) if old_manifest_text else None
    old_graph_text = _read_or_none(bp / "t1" / "graph.json")
    old_tiers = old_manifest.get("tiers", {}) if old_manifest else {}

    t1_changed = not (
        old_manifest is not None
        and not index_changed
        and not tree_changed
        and old_graph_text == graph_text
        and _read_or_none(bp / "t1" / "docs.jsonl") == docs_text
        and _read_or_none(bp / "t1" / "skills.json") == skills_text
        and _read_or_none(bp / "t1" / "todos.json") == todos_text
        and _read_or_none(bp / "t1" / "conventions.json") == conventions_text
    )

    # T2 (spec/30): gated by [modules] vectors; failures degrade the tier, never the compile.
    enabled, instruction = t2_gate(config)
    if "t2" not in wanted:
        t2_changed = False
        if not enabled:
            t2_status = "off"
        elif not t1_changed and old_tiers.get("t2") == "fresh":
            t2_status = "fresh"
        else:
            t2_status = "stale"  # --only t1 skipped T2 while its inputs moved
    elif enabled:
        outcome = run_t2_stage(bp, records, config.models.embedding, full=full)
        t2_status, t2_changed = outcome.status, outcome.changed
        if outcome.warning:
            warnings.append(outcome.warning)
    else:
        t2_status, t2_changed = "off", False
        if instruction and old_tiers.get("t2") != "off":
            warnings.append(instruction)  # said once: the next manifest records t2 = off

    # Similarity gaps (spec/45): advisory, like timeline.json — rides T2's
    # freshness, never blocks compile, not tracked as a manifest tier. Skipped
    # entirely on --only compiles (mirrors _write_timeline's own scope).
    if wanted == {"t1", "t2", "t3"}:
        sg_enabled, _ = similarity_gaps_gate(config, t2_status)
        if sg_enabled:
            try:
                run_similarity_gaps_stage(bp, root, graph, records, config)
            except Exception as error:  # never let a gap-detector surprise break compile
                logger.warning("similarity-gaps: skipped (%s)", error)
        else:
            gaps_file = bp / "t1" / "similarity-gaps.json"
            if gaps_file.is_file():
                gaps_file.unlink()  # off/no-longer-fresh — an absent artifact is the honest state

    # T3 (spec/40): extraction runs last and never blocks T1/T2. Gated by
    # [modules] graph; like T2 a failure degrades the tier, never the compile.
    t3_enabled, t3_instruction = t3_gate(config)
    t3_summary = None
    if "t3" not in wanted:
        t3_changed = False
        if not t3_enabled:
            t3_status = "off"
        elif not t1_changed and old_tiers.get("t3") == "fresh":
            t3_status = "fresh"
        else:
            t3_status = "stale"  # --only t1 skipped T3 while its chunk inputs moved
    elif t3_enabled:
        outcome = run_t3_stage(bp, records, build_chunks(records), config, full=full, sample=sample)
        t3_status, t3_changed = outcome.status, outcome.changed
        t3_summary = outcome.summary
        if outcome.warning:
            warnings.append(outcome.warning)
    else:
        t3_status, t3_changed = "off", False
        if t3_instruction and old_tiers.get("t3") != "off":
            warnings.append(t3_instruction)  # said once: the next manifest records t3 = off

    tiers = {"t1": "fresh", "t2": t2_status, "t3": t3_status}
    update = check_for_update("python", __version__, enabled=config.update.check)
    news = whats_new_for(old_manifest, config)
    # The opt-in AGENTS.md brain report rides along on every compile so it stays
    # true even when nothing else changed (e.g. the markers were just installed).
    _refresh_report(root, bp, graph, tiers, skills, update, news, conventions)
    artifacts_changed = t1_changed or t2_changed or t3_changed
    unchanged = not artifacts_changed and old_manifest is not None and old_tiers == tiers
    if unchanged and not full:
        return CompileResult(False, old_manifest["seq"], graph["stats"], None, warnings, t3_summary,
                             update=update, whats_new=news)

    _atomic_write(bp / "t1" / "graph.json", graph_text.encode("utf-8"))
    _atomic_write(bp / "t1" / "docs.jsonl", docs_text.encode("utf-8"))
    _atomic_write(bp / "t1" / "skills.json", skills_text.encode("utf-8"))
    _atomic_write(bp / "t1" / "todos.json", todos_text.encode("utf-8"))
    _atomic_write(bp / "t1" / "conventions.json", conventions_text.encode("utf-8"))
    _write_timeline(root, config, cfg_root)  # advisory (spec/90) — rides along, never blocks

    if old_manifest is None:
        seq = 1
    else:  # tier-status-only transitions rewrite the manifest without spending a seq
        seq = old_manifest["seq"] + (1 if artifacts_changed else 0)

    index_doc = next((d for d in docs if d.path == INDEX_FILE), None)
    manifest = {
        "bundle_root": ".",
        "compiled_at": _now(),
        "files": {d.path: {"bytes": d.size, "sha256": d.sha256} for d in docs},
        "generator": _generator(),
        "index_md": {
            "content_hash": index_doc.sha256 if index_doc else None,
            "managed": "section",
        },
        "seq": seq,
        "spec_version": SPEC_VERSION,
        "tiers": tiers,
    }
    _atomic_write(bp / "manifest.json", canonical_json(manifest).encode("utf-8"))

    delta = None
    if old_graph_text is not None and artifacts_changed:
        delta = diff_graphs(json.loads(old_graph_text), graph)
        old_files = old_manifest["files"] if old_manifest else {}
        new_files = manifest["files"]
        delta["cause"] = {
            "paths": sorted(
                p for p in old_files.keys() | new_files.keys()
                if old_files.get(p, {}).get("sha256") != new_files.get(p, {}).get("sha256")
            ),
            "tier": "t1" if t1_changed else ("t2" if t2_changed else "t3"),
        }
        delta["seq"] = seq

    return CompileResult(not unchanged, seq, graph["stats"], delta, warnings, t3_summary, update=update,
                         whats_new=news)


def whats_new_for(old_manifest: dict | None, config: Config) -> dict | None:
    """The what's-new notice for this compile (spec/80): `since` is the version
    that wrote the manifest the compile started from — the one that last
    compiled this brain — and the format is the brain's own stamp."""
    generator = (old_manifest or {}).get("generator") or {}
    since = generator.get("version") if isinstance(generator, dict) else None
    brain_format = config.brain.format if config.brain.is_brain else None
    return _whats_new(load_ledger(), __version__, since if isinstance(since, str) else None, brain_format)


def _compile_t2_only(root: Path, bp: Path, config: Config) -> CompileResult:
    """`--only t2`: refresh vectors from the already-compiled docs substrate.

    Chunks derive from t1/docs.jsonl (spec/30), so T1 artifacts and the file
    map stay exactly as the last full compile left them."""
    old_manifest_text = _read_or_none(bp / "manifest.json")
    docs_text = _read_or_none(bp / "t1" / "docs.jsonl")
    graph_text = _read_or_none(bp / "t1" / "graph.json")
    if old_manifest_text is None or docs_text is None or graph_text is None:
        return CompileResult(False, 0, {}, None, ["nothing compiled yet — run: brainpick compile"])
    old_manifest = json.loads(old_manifest_text)
    stats = json.loads(graph_text).get("stats", {})
    records = [json.loads(line) for line in docs_text.splitlines() if line]

    warnings: list[str] = []
    enabled, instruction = t2_gate(config)
    if enabled:
        outcome = run_t2_stage(bp, records, config.models.embedding)
        t2_status, t2_changed = outcome.status, outcome.changed
        if outcome.warning:
            warnings.append(outcome.warning)
    else:
        t2_status, t2_changed = "off", False
        if instruction and old_manifest.get("tiers", {}).get("t2") != "off":
            warnings.append(instruction)

    tiers = dict(old_manifest.get("tiers", {}))
    tiers["t2"] = t2_status
    if not t2_changed and tiers == old_manifest.get("tiers"):
        return CompileResult(False, old_manifest["seq"], stats, None, warnings)

    manifest = dict(old_manifest)
    manifest["tiers"] = tiers
    manifest["seq"] = old_manifest["seq"] + (1 if t2_changed else 0)
    manifest["compiled_at"] = _now()
    manifest["generator"] = _generator()
    _atomic_write(bp / "manifest.json", canonical_json(manifest).encode("utf-8"))
    return CompileResult(True, manifest["seq"], stats, None, warnings)


def _compile_t3_only(
    root: Path, bp: Path, config: Config, full: bool = False, sample: int | None = None,
) -> CompileResult:
    """`--only t3`: (re)extract the entity graph from the already-compiled docs.

    Chunks derive from t1/docs.jsonl (spec/40 reuses the T2 chunker), so T1/T2
    artifacts and the file map stay exactly as the last compile left them. A
    `--sample` preview reports what it found without a full pass."""
    old_manifest_text = _read_or_none(bp / "manifest.json")
    docs_text = _read_or_none(bp / "t1" / "docs.jsonl")
    graph_text = _read_or_none(bp / "t1" / "graph.json")
    if old_manifest_text is None or docs_text is None or graph_text is None:
        return CompileResult(False, 0, {}, None, ["nothing compiled yet — run: brainpick compile"])
    old_manifest = json.loads(old_manifest_text)
    stats = json.loads(graph_text).get("stats", {})
    records = [json.loads(line) for line in docs_text.splitlines() if line]

    warnings: list[str] = []
    enabled, instruction = t3_gate(config)
    t3_summary = None
    if enabled:
        outcome = run_t3_stage(bp, records, build_chunks(records), config, full=full, sample=sample)
        t3_status, t3_changed = outcome.status, outcome.changed
        t3_summary = outcome.summary
        if outcome.warning:
            warnings.append(outcome.warning)
    else:
        t3_status, t3_changed = "off", False
        if instruction and old_manifest.get("tiers", {}).get("t3") != "off":
            warnings.append(instruction)

    tiers = dict(old_manifest.get("tiers", {}))
    tiers["t3"] = t3_status
    if not t3_changed and tiers == old_manifest.get("tiers"):
        return CompileResult(False, old_manifest["seq"], stats, None, warnings, t3_summary)

    manifest = dict(old_manifest)
    manifest["tiers"] = tiers
    manifest["seq"] = old_manifest["seq"] + (1 if t3_changed else 0)
    manifest["compiled_at"] = _now()
    manifest["generator"] = _generator()
    _atomic_write(bp / "manifest.json", canonical_json(manifest).encode("utf-8"))
    return CompileResult(True, manifest["seq"], stats, None, warnings, t3_summary)


def check_fresh(
    root: str | Path,
    config: Config | None = None,
    config_root: Path | None = None,
) -> Freshness:
    """The commit gate — deliberately T1-only: it must stay deterministic and
    model-free (spec/10). T2 staleness (vectors lagging the chunks) is reported
    by `status`/`doctor` instead, so a missing embedding backend can never
    block a commit. `root` follows [bundle] root exactly like `run_compile`."""
    if config is None:
        cfg_root = Path(config_root).resolve() if config_root is not None else Path(root).resolve()
        root, config = resolve_bundle(root)
    else:
        cfg_root = Path(config_root).resolve() if config_root is not None else None
    root = Path(root)
    bp = root / ".brainpick"
    if not (bp / "manifest.json").is_file():
        return Freshness(False, "never compiled — run: brainpick compile")

    docs = _scan_bundle(root, config, cfg_root)
    index_text, disk_index = _prospective_index(root, docs)
    if index_text != disk_index:
        return Freshness(False, "stale — run: brainpick compile")
    tree_rel, tree_text, disk_tree = _prospective_skilltree(root, docs, config)
    if tree_rel is not None and tree_text != disk_tree:
        return Freshness(False, "stale — run: brainpick compile")

    graph_text = canonical_json(build_graph(docs))
    docs_text = canonical_jsonl(build_docs_records(docs))
    skills_text = canonical_json(build_skills(docs, root))
    todos_text = canonical_json(build_todos(docs, root))
    conventions_text = canonical_json(build_conventions(docs))
    if (
        _read_or_none(bp / "t1" / "graph.json") != graph_text
        or _read_or_none(bp / "t1" / "docs.jsonl") != docs_text
        or _read_or_none(bp / "t1" / "skills.json") != skills_text
        or _read_or_none(bp / "t1" / "todos.json") != todos_text
        or _read_or_none(bp / "t1" / "conventions.json") != conventions_text
    ):
        return Freshness(False, "stale — run: brainpick compile")
    return Freshness(True, "fresh")
