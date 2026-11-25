"""[agent] optional persona and always-on instructions: config-level, never compiled/indexed,
injected natively via MCP instructions and per-harness adapters."""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import warnings
from pathlib import Path

from brainpick.agent_prompt import render_agent_prompt, resolve_agent_prompt_files
from brainpick.compile.pipeline import check_fresh, run_compile
from brainpick.config import load_config
from brainpick.federation import CORTEX, IMPLANT, Brain, BrainSet, resolve_brain_set
from brainpick.integrate import run_integrate
from brainpick.mcp_server import _instructions, search_payload
from brainpick.serve.app import build_app
from brainpick.serve.state import ServeState

from conftest import FIXTURE_BUNDLES


def _copy_bundle(tmp_path: Path, name: str = "kotiaurinko") -> Path:
    dest = tmp_path / name
    shutil.copytree(FIXTURE_BUNDLES / name, dest)
    return dest


def test_agent_config_parses_cleanly_without_warnings(tmp_path):
    (tmp_path / "brainpick.toml").write_text(
        '[agent]\npersona = "persona.md"\ninstructions = "instructions.md"\n',
        encoding="utf-8",
    )
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        cfg = load_config(tmp_path)
    assert caught == []
    assert cfg.agent.persona == "persona.md"
    assert cfg.agent.instructions == "instructions.md"


def test_absent_agent_prompt_files_are_silently_skipped(tmp_path):
    (tmp_path / "brainpick.toml").write_text(
        '[agent]\npersona = "missing-persona.md"\ninstructions = "missing-instructions.md"\n',
        encoding="utf-8",
    )
    cfg = load_config(tmp_path)
    assert resolve_agent_prompt_files(tmp_path, cfg) == []
    assert render_agent_prompt(tmp_path, cfg) is None


def test_existing_agent_prompt_files_load_persona_then_instructions(tmp_path):
    (tmp_path / "brainpick.toml").write_text(
        '[agent]\npersona = "persona.md"\ninstructions = "instructions.md"\n',
        encoding="utf-8",
    )
    (tmp_path / "persona.md").write_text("You are Kuura, a calm Nordic engineer.", encoding="utf-8")
    (tmp_path / "instructions.md").write_text("Always reply concisely in Finnish.", encoding="utf-8")
    cfg = load_config(tmp_path)
    files = resolve_agent_prompt_files(tmp_path, cfg)
    assert [f.role for f in files] == ["persona", "instructions"]
    rendered = render_agent_prompt(tmp_path, cfg)
    assert rendered is not None
    assert rendered.index("Kuura") < rendered.index("Always reply concisely in Finnish.")


def test_agent_prompt_files_are_never_compiled_indexed_or_searched(tmp_path):
    bundle = _copy_bundle(tmp_path)
    (bundle / "brainpick.toml").write_text(
        '[agent]\npersona = "persona.md"\ninstructions = "instructions.md"\n',
        encoding="utf-8",
    )
    (bundle / "persona.md").write_text(
        "# Persona\n\nSecret identity token: XYZZY_PERSONA_SENTINEL.\n", encoding="utf-8",
    )
    (bundle / "instructions.md").write_text(
        "# Always\n\nMandatory directive: XYZZY_INSTRUCTIONS_SENTINEL.\n", encoding="utf-8",
    )
    run_compile(bundle)

    docs_lines = (bundle / ".brainpick" / "t1" / "docs.jsonl").read_text(encoding="utf-8").splitlines()
    paths = {json.loads(line)["path"] for line in docs_lines}
    assert "persona.md" not in paths
    assert "instructions.md" not in paths
    assert "XYZZY_PERSONA_SENTINEL" not in (bundle / "index.md").read_text(encoding="utf-8")

    state = ServeState(bundle, load_config(bundle))
    assert search_payload(state, "XYZZY_PERSONA_SENTINEL")["hits"] == []
    assert search_payload(state, "XYZZY_INSTRUCTIONS_SENTINEL")["hits"] == []


def test_mcp_instructions_include_single_and_federated_agent_prompts(tmp_path):
    cortex_dir = _copy_bundle(tmp_path, "kotiaurinko")
    (cortex_dir / "brainpick.toml").write_text(
        '[agent]\npersona = "persona.md"\ninstructions = "instructions.md"\n',
        encoding="utf-8",
    )
    (cortex_dir / "persona.md").write_text("Identity: Kuura.", encoding="utf-8")
    (cortex_dir / "instructions.md").write_text("Rule: never guess paths.", encoding="utf-8")
    run_compile(cortex_dir)

    single_text = _instructions(ServeState(cortex_dir, load_config(cortex_dir)))
    assert "Identity: Kuura." in single_text
    assert "Rule: never guess paths." in single_text

    implant_dir = _copy_bundle(tmp_path, "kotikirja")
    (implant_dir / "brainpick.toml").write_text(
        '[agent]\ninstructions = "project-rules.md"\n',
        encoding="utf-8",
    )
    (implant_dir / "project-rules.md").write_text("Project rule: keep commits small.", encoding="utf-8")
    run_compile(implant_dir)

    brain_set = BrainSet([
        Brain(alias="brain", root=cortex_dir, role=CORTEX),
        Brain(alias="kirja", root=implant_dir, role=IMPLANT, here=True),
    ])
    fed_text = _instructions(brain_set)
    assert "Identity: Kuura." in fed_text
    assert "Rule: never guess paths." in fed_text
    assert "Project rule: keep commits small." in fed_text
    assert fed_text.index("Identity: Kuura.") < fed_text.index("Project rule: keep commits small.")


def test_integrate_emits_harness_native_agent_prompt_wiring(tmp_path, capsys):
    repo = tmp_path / "repo"
    (repo / ".git").mkdir(parents=True)
    shutil.copytree(FIXTURE_BUNDLES / "kotiaurinko", repo / "_brain")
    (repo / "brainpick.toml").write_text(
        '[bundle]\nroot = "_brain"\n\n[agent]\npersona = "persona.md"\ninstructions = "instructions.md"\n',
        encoding="utf-8",
    )
    persona = repo / "persona.md"
    instructions = repo / "instructions.md"
    persona.write_text("Identity: Kuura.", encoding="utf-8")
    instructions.write_text("Always be direct.", encoding="utf-8")

    assert run_integrate("antigravity", repo) == 0
    ag_out = capsys.readouterr().out
    assert str(persona) in ag_out and "~/.gemini/config/rules" in ag_out

    assert run_integrate("claude-code", repo) == 0
    cc_out = capsys.readouterr().out
    assert f"@{persona}" in cc_out and f"@{instructions}" in cc_out

    assert run_integrate("opencode", repo) == 0
    oc_out = capsys.readouterr().out
    assert '"instructions"' in oc_out and str(persona) in oc_out

    assert run_integrate("dsh", repo) == 0
    dsh_out = capsys.readouterr().out
    assert str(persona) in dsh_out and str(instructions) in dsh_out

    assert run_integrate("claude-desktop", repo) == 0
    cd_out = capsys.readouterr().out
    assert "persona.md" in cd_out and "MCP instructions" in cd_out


def test_subdir_bundle_excludes_agent_files_from_compile_fresh_timeline_and_loads_in_serve(tmp_path):
    for bundle_decl in ("_brain", "./_brain"):
        repo = tmp_path / f"repo_{bundle_decl.replace('/', '_').replace('.', 'dot')}"
        shutil.copytree(FIXTURE_BUNDLES / "kotiaurinko", repo / "_brain")
        (repo / "brainpick.toml").write_text(
            f'[bundle]\nroot = "{bundle_decl}"\n\n[agent]\npersona = "_brain/persona.md"\ninstructions = "instructions.md"\n',
            encoding="utf-8",
        )
        (repo / "_brain" / "persona.md").write_text("Subdir persona: KUURA_SUBDIR_TOKEN.\n", encoding="utf-8")
        (repo / "instructions.md").write_text("Subdir rule: STAY_CONCISE.\n", encoding="utf-8")

        # Initialize a git repo so timeline.json is generated too
        subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
        subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=repo, check=True)
        subprocess.run(["git", "config", "user.name", "Test"], cwd=repo, check=True)
        subprocess.run(["git", "add", "-A"], cwd=repo, check=True)
        subprocess.run(["git", "commit", "-q", "-m", "initial"], cwd=repo, check=True)

        run_compile(repo)
        assert check_fresh(repo).fresh is True

        docs_lines = (repo / "_brain" / ".brainpick" / "t1" / "docs.jsonl").read_text(encoding="utf-8").splitlines()
        paths = {json.loads(line)["path"] for line in docs_lines}
        assert "persona.md" not in paths

        timeline_path = repo / "_brain" / ".brainpick" / "t1" / "timeline.json"
        if timeline_path.is_file():
            assert "persona.md" not in timeline_path.read_text(encoding="utf-8")

        # HTTP serve (build_app) preserves config_root and injects [agent] prompts
        app = build_app(repo)
        serve_instructions = _instructions(app.state.brainpick)
        assert "KUURA_SUBDIR_TOKEN" in serve_instructions
        assert "STAY_CONCISE" in serve_instructions

        # Federation resolve_brain_set preserves config_root too
        bset = resolve_brain_set([str(repo)])
        assert "KUURA_SUBDIR_TOKEN" in _instructions(bset)


def test_shared_config_confines_agent_paths_while_local_and_env_allow_external(tmp_path):
    secret = tmp_path / "outside.md"
    secret.write_text("EXTERNAL_AGENT_TEXT", encoding="utf-8")

    # Shared brainpick.toml: .. traversal, absolute path, ~, and escaping symlink are rejected
    for bad_path in ("../outside.md", str(secret), "~/outside.md"):
        repo = tmp_path / f"bad_{abs(hash(bad_path))}"
        repo.mkdir()
        (repo / "brainpick.toml").write_text(
            f'[agent]\npersona = {json.dumps(bad_path)}\n',
            encoding="utf-8",
        )
        cfg = load_config(repo, env={"HOME": str(tmp_path)})
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            files = resolve_agent_prompt_files(repo, cfg, env={"HOME": str(tmp_path)})
        assert files == []
        assert any("brainpick.local.toml" in str(w.message) for w in caught)

    # Escaping symlink inside repo declared in shared brainpick.toml is rejected too
    sym_repo = tmp_path / "sym_repo"
    sym_repo.mkdir()
    (sym_repo / "escape.md").symlink_to(secret)
    (sym_repo / "brainpick.toml").write_text('[agent]\npersona = "escape.md"\n', encoding="utf-8")
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        assert resolve_agent_prompt_files(sym_repo, load_config(sym_repo)) == []
    assert any("brainpick.local.toml" in str(w.message) for w in caught)

    # Machine-local brainpick.local.toml IS trusted to reference external paths
    local_repo = tmp_path / "local_repo"
    local_repo.mkdir()
    (local_repo / "brainpick.local.toml").write_text(
        f'[agent]\npersona = {json.dumps(str(secret))}\n',
        encoding="utf-8",
    )
    local_cfg = load_config(local_repo)
    assert render_agent_prompt(local_repo, local_cfg) == "EXTERNAL_AGENT_TEXT"

    # Env override IS trusted to reference external paths
    env_repo = tmp_path / "env_repo"
    env_repo.mkdir()
    env = {**os.environ, "BRAINPICK_AGENT_INSTRUCTIONS": str(secret)}
    env_cfg = load_config(env_repo, env=env)
    assert render_agent_prompt(env_repo, env_cfg, env=env) == "EXTERNAL_AGENT_TEXT"


def test_non_utf8_agent_file_is_skipped_and_federated_dedup_and_fallback(tmp_path):
    bad_dir = tmp_path / "bad_utf8"
    bad_dir.mkdir()
    (bad_dir / "brainpick.toml").write_text('[agent]\npersona = "binary.md"\n', encoding="utf-8")
    (bad_dir / "binary.md").write_bytes(b"\xff\xfe\x00\x80not utf8")
    assert resolve_agent_prompt_files(bad_dir, load_config(bad_dir)) == []

    # Same brain is both cortex and here -> injected only once
    cortex = _copy_bundle(tmp_path, "kotiaurinko")
    (cortex / "brainpick.toml").write_text('[agent]\npersona = "p.md"\n', encoding="utf-8")
    (cortex / "p.md").write_text("UNIQUE_CORTEX_LINE", encoding="utf-8")
    other = _copy_bundle(tmp_path, "kotikirja")
    both = BrainSet([
        Brain(alias="brain", root=cortex, role=CORTEX, here=True),
        Brain(alias="kirja", root=other, role=IMPLANT, here=False),
    ])
    text = _instructions(both)
    assert text.count("UNIQUE_CORTEX_LINE") == 1

    # Neither cortex nor here -> falls back to first brain in set
    fallback = BrainSet([
        Brain(alias="a", root=cortex, role=IMPLANT, here=False),
        Brain(alias="b", root=other, role=IMPLANT, here=False),
    ])
    assert "UNIQUE_CORTEX_LINE" in _instructions(fallback)

