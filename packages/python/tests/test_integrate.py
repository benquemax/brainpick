"""`brainpick integrate` (skill, MCP snippets, the AGENTS.md report) and the
compile-side report fill. The shipped skill must match the repo-root canonical."""
import json
import shutil

import pytest
import yaml

from brainpick.compile.pipeline import run_compile
from brainpick.compile.t1 import REPORT_BEGIN_PREFIX, REPORT_END_MARKER
from brainpick.integrate import (
    RITUAL_BEGIN_PREFIX,
    RITUAL_END_MARKER,
    RITUAL_VERSION,
    SKILL_DESTINATIONS,
    _REPORT_PLACEHOLDER,
    exported_skill_stubs,
    install_ritual,
    render_ritual_block,
    render_skill_stub,
    ritual_path,
    run_integrate,
    skill_path,
    skill_text,
)

from conftest import FIXTURE_BUNDLES, REPO_ROOT

CANONICAL = REPO_ROOT / "integrations" / "skill" / "SKILL.md"


@pytest.fixture
def repo(tmp_path):
    """A git repo whose bundle is the kotiaurinko fixture in a subdirectory."""
    (tmp_path / ".git").mkdir()
    bundle = tmp_path / "wiki"
    shutil.copytree(FIXTURE_BUNDLES / "kotiaurinko", bundle)
    return tmp_path, bundle


# -- the Agent Skill: one canonical copy, byte-identical shipped copy --------------


def test_skill_parity_shipped_equals_canonical():
    assert skill_path().read_text(encoding="utf-8") == CANONICAL.read_text(encoding="utf-8")
    text = skill_text()
    assert text.startswith("---\nname: brainpick\n")  # Anthropic agent-skills front matter
    assert "description:" in text.split("---", 2)[1]


# -- integrate claude-code / opencode ---------------------------------------------


def test_integrate_claude_code_writes_skill_and_prints_snippets(repo, capsys):
    root, bundle = repo
    assert run_integrate("claude-code", bundle) == 0
    skill = root / SKILL_DESTINATIONS["claude-code"]
    assert skill.read_text(encoding="utf-8") == CANONICAL.read_text(encoding="utf-8")
    out = capsys.readouterr().out
    assert "PreToolUse" in out and "Grep|Glob" in out  # graph-before-grep hook
    assert "claude mcp add brainpick" in out            # reused snippet builder


def test_integrate_opencode_writes_skill_under_its_convention(repo, capsys):
    root, bundle = repo
    assert run_integrate("opencode", bundle) == 0
    skill = root / SKILL_DESTINATIONS["opencode"]
    assert skill.read_text(encoding="utf-8") == CANONICAL.read_text(encoding="utf-8")
    assert "opencode" in capsys.readouterr().out.lower()


def test_integrate_dsh_writes_skill_and_prints_cordis_insert(repo, capsys):
    root, bundle = repo
    assert run_integrate("dsh", bundle) == 0
    skill = root / SKILL_DESTINATIONS["dsh"]
    assert skill.read_text(encoding="utf-8") == CANONICAL.read_text(encoding="utf-8")
    out = capsys.readouterr().out
    assert "@deepseek-ai/dsh-mcp-client" in out       # the mcp-client bundle
    assert "cordis.patch.yml" in out                   # where the row goes
    assert "serverName: brainpick" in out
    # The root rides inside a JSON args row, so assert it as the snippet encodes
    # it — on Windows the raw path and its JSON form differ by every backslash.
    assert json.dumps(str(bundle)) in out              # resolved absolute root, not a stale path
    assert "claude mcp add" not in out                 # dsh has no such command


def test_integrate_dry_run_is_inert(repo, capsys):
    root, bundle = repo
    assert run_integrate("claude-code", bundle, dry_run=True) == 0
    assert not (root / ".claude").exists()
    assert run_integrate("dsh", bundle, dry_run=True) == 0
    assert not (root / ".claude").exists()
    assert run_integrate("agents-md", bundle, dry_run=True) == 0
    assert not (root / "AGENTS.md").exists()


# -- integrate agents-md: create, mark, compile, fill -----------------------------


def test_integrate_agents_md_creates_markers_and_fills_the_block(repo):
    root, bundle = repo
    assert run_integrate("agents-md", bundle) == 0
    text = (root / "AGENTS.md").read_text(encoding="utf-8")
    assert REPORT_BEGIN_PREFIX in text and REPORT_END_MARKER in text
    assert "Consult the brain BEFORE grepping" in text
    assert "- Counts: 10 docs · 20 links · 8 tags · 1 orphans · 1 ghosts" in text
    assert "Bundle root: wiki" in text  # the bundle is a subdir of the repo


def test_integrate_agents_md_places_report_above_henxels(repo):
    root, bundle = repo
    agents = root / "AGENTS.md"
    agents.write_text(
        "# AGENTS.md\n\nIntro.\n\n<!-- henxels:begin -->\ncontract\n<!-- henxels:end -->\n",
        encoding="utf-8",
    )
    run_integrate("agents-md", bundle)
    text = agents.read_text(encoding="utf-8")
    assert text.index(REPORT_BEGIN_PREFIX) < text.index("<!-- henxels:begin -->")
    assert "Intro." in text and "contract" in text


# -- the compile-side fill (spec/20 mechanics) ------------------------------------


def test_compile_fills_a_marked_repo_agents_md(repo):
    root, bundle = repo
    agents = root / "AGENTS.md"
    agents.write_text(
        f"top matter\n\n{REPORT_BEGIN_PREFIX}old) -->\nplaceholder\n{REPORT_END_MARKER}\nbottom matter\n",
        encoding="utf-8",
    )
    run_compile(bundle)
    text = agents.read_text(encoding="utf-8")
    assert "placeholder" not in text
    assert "- Counts: 10 docs" in text
    assert text.startswith("top matter\n")
    assert text.rstrip().endswith("bottom matter")


def test_compile_never_creates_agents_md(repo):
    root, bundle = repo
    run_compile(bundle)
    assert not (root / "AGENTS.md").exists()
    assert not (bundle / "AGENTS.md").exists()


def test_compile_report_fill_is_idempotent(repo):
    root, bundle = repo
    agents = root / "AGENTS.md"
    agents.write_text(f"x\n\n{REPORT_BEGIN_PREFIX}p) -->\n_\n{REPORT_END_MARKER}\n", encoding="utf-8")
    run_compile(bundle)
    first = agents.read_bytes()
    run_compile(bundle)
    assert agents.read_bytes() == first  # a second compile rewrites nothing


def test_compile_never_claims_another_bundles_report(repo, caplog):
    """spec/20: the report's `Bundle root:` line is an ownership claim. A scratch
    bundle compiled elsewhere in the same repo must leave the repo's block alone."""
    root, bundle = repo
    agents = root / "AGENTS.md"
    agents.write_text(f"x\n\n{REPORT_BEGIN_PREFIX}p) -->\n_\n{REPORT_END_MARKER}\n", encoding="utf-8")
    run_compile(bundle)
    claimed = agents.read_bytes()
    assert b"- Bundle root: wiki\n" in claimed

    scratch = root / "_temp" / "scratch"
    shutil.copytree(FIXTURE_BUNDLES / "kotiaivot", scratch)
    with caplog.at_level("WARNING"):
        run_compile(scratch)
    assert agents.read_bytes() == claimed
    assert any("_temp/scratch" in r.message and "wiki" in r.message and "AGENTS.md" in r.message
               for r in caplog.records)

    run_compile(bundle)  # the owner still refreshes it
    assert agents.read_bytes() == claimed


def test_compile_refreshes_a_report_whose_bundle_is_its_own_repo(tmp_path):
    (tmp_path / ".git").mkdir()
    shutil.copytree(FIXTURE_BUNDLES / "kotiaurinko", tmp_path, dirs_exist_ok=True)
    agents = tmp_path / "AGENTS.md"
    agents.write_text(f"{REPORT_BEGIN_PREFIX}p) -->\n_\n{REPORT_END_MARKER}\n", encoding="utf-8")
    run_compile(tmp_path)
    assert b"- Bundle root: .\n" in agents.read_bytes()
    first = agents.read_bytes()
    run_compile(tmp_path)
    assert agents.read_bytes() == first


# -- exported skills: pointer stubs beside the brainpick skill (spec/85) ---------


@pytest.fixture
def brain_repo(tmp_path):
    """A git repo whose bundle is the kotiaivot brain (one skill exports itself)."""
    (tmp_path / ".git").mkdir()
    bundle = tmp_path / "brain"
    shutil.copytree(FIXTURE_BUNDLES / "kotiaivot", bundle)
    return tmp_path, bundle


def test_skill_stub_is_a_pointer_not_a_copy():
    stub = render_skill_stub({
        "depends_on": ["skills/veden-keitto.md"], "description": "Use when brewing.",
        "export": ["agent-skill"], "path": "skills/kahvin-keitto.md", "title": "Kahvin keitto",
        "tools": ["tools/keita"],
    })
    assert stub.startswith("---\nname: kahvin-keitto\ndescription: Use when brewing.\n---\n")
    assert "# Kahvin keitto" in stub
    assert "`brain_read skills/kahvin-keitto.md`" in stub
    assert "- Prerequisites: skills/veden-keitto.md" in stub
    assert "- Tools: tools/keita" in stub
    bare = render_skill_stub({"depends_on": [], "description": None, "export": ["agent-skill"],
                              "path": "skills/x.md", "title": "X", "tools": []})
    assert "description: X\n" in bare and "- Prerequisites: none" in bare and "- Tools: none" in bare


def test_exported_skill_stubs_come_from_skills_json_in_path_order(brain_repo):
    root, bundle = brain_repo
    run_compile(bundle)
    stubs = exported_skill_stubs(bundle)
    assert [s["path"] for s in stubs] == ["skills/kahvin-keitto.md"]  # veden-keitto has no export


@pytest.mark.parametrize("target", ["claude-code", "opencode", "dsh"])
def test_integrate_writes_a_stub_per_exported_skill(brain_repo, target, capsys):
    root, bundle = brain_repo
    run_compile(bundle)
    assert run_integrate(target, bundle) == 0
    skills_dir = (root / SKILL_DESTINATIONS[target]).parent.parent
    stub = skills_dir / "kahvin-keitto" / "SKILL.md"
    assert stub.is_file()
    assert "This skill lives in the brain at `skills/kahvin-keitto.md`" in stub.read_text(encoding="utf-8")
    assert not (skills_dir / "veden-keitto").exists()
    assert "exported skill" in capsys.readouterr().out


def test_integrate_skips_a_stub_that_would_shadow_brainpick(brain_repo, capsys):
    root, bundle = brain_repo
    (bundle / "skills" / "brainpick.md").write_text(
        "---\ntype: skill\ntitle: Brainpick\nexport: agent-skill\n---\n# Brainpick\n\n"
        "[Kahvin keitto](kahvin-keitto.md)\n", encoding="utf-8")
    run_compile(bundle)
    assert run_integrate("claude-code", bundle) == 0
    skill = root / SKILL_DESTINATIONS["claude-code"]
    assert skill.read_text(encoding="utf-8") == CANONICAL.read_text(encoding="utf-8")
    assert "shadow" in capsys.readouterr().out


def test_integrate_dry_run_names_the_stubs_without_writing(brain_repo, capsys):
    root, bundle = brain_repo
    run_compile(bundle)
    assert run_integrate("claude-code", bundle, dry_run=True) == 0
    assert not (root / ".claude").exists()
    assert "kahvin-keitto" in capsys.readouterr().out


# -- the brain ritual block (spec/20) ---------------------------------------------


def test_ritual_parity_shipped_equals_canonical():
    canonical = REPO_ROOT / "integrations" / "ritual" / "RITUAL.md"
    assert ritual_path().read_text(encoding="utf-8") == canonical.read_text(encoding="utf-8")
    block = render_ritual_block()
    assert block.startswith(f"{RITUAL_BEGIN_PREFIX}{RITUAL_VERSION}) -->\n")
    assert block.endswith(RITUAL_END_MARKER + "\n")
    assert "git pull --ff-only" in block and "git push" in block


def test_ritual_block_is_the_conformance_golden():
    golden = REPO_ROOT / "spec" / "fixtures" / "expected" / "ritual-block.md"
    assert render_ritual_block() == golden.read_text(encoding="utf-8")


def test_ritual_v2_compiles_from_the_config_root_and_replaces_the_v1_advice():
    """v1 said `--root <bundle>`; on a repo-root config with [bundle] root that
    compiles with defaults (spec/80). v2 says `--root .` from the repo root and
    an installed v1 block is upgraded in place."""
    assert RITUAL_VERSION >= 2
    block = render_ritual_block()
    assert "brainpick compile --root ." in block
    assert "--root <bundle>" not in block and "not always the repo root" not in block
    v1 = (f"{RITUAL_BEGIN_PREFIX}1) -->\n1. run `brainpick compile --root <bundle>`\n"
          f"{RITUAL_END_MARKER}\n")
    assert install_ritual("# A\n\n" + v1) == "# A\n\n" + block


def test_install_ritual_goes_directly_below_the_report_block():
    text = "# A\n\nIntro.\n\n" + _REPORT_PLACEHOLDER + "\n\n<!-- henxels:begin -->\nc\n<!-- henxels:end -->\n"
    out = install_ritual(text)
    body = out[out.index(REPORT_END_MARKER) + len(REPORT_END_MARKER):]
    assert body.startswith("\n\n" + RITUAL_BEGIN_PREFIX)
    assert out.index(RITUAL_END_MARKER) < out.index("<!-- henxels:begin -->")
    assert "Intro." in out and "\nc\n" in out


def test_install_ritual_without_a_report_follows_the_report_placement():
    out = install_ritual("# A\n\nIntro.\n\n<!-- henxels:begin -->\nc\n<!-- henxels:end -->\n")
    assert out.index(RITUAL_BEGIN_PREFIX) < out.index("<!-- henxels:begin -->")
    assert install_ritual("# A\n").endswith(RITUAL_END_MARKER + "\n")


def test_install_ritual_is_idempotent_and_replaces_an_older_version():
    once = install_ritual("# A\n")
    assert install_ritual(once) == once
    stale = once.replace(f"{RITUAL_BEGIN_PREFIX}{RITUAL_VERSION}) -->", f"{RITUAL_BEGIN_PREFIX}0) -->")
    stale = stale.replace("git pull --ff-only", "OLD TEXT")
    assert install_ritual(stale) == once


def test_integrate_agents_md_installs_the_ritual_below_the_report(repo, capsys):
    root, bundle = repo
    assert run_integrate("agents-md", bundle) == 0
    text = (root / "AGENTS.md").read_text(encoding="utf-8")
    assert text.index(REPORT_END_MARKER) < text.index(RITUAL_BEGIN_PREFIX)
    assert "ritual: installed" in capsys.readouterr().out
    run_integrate("agents-md", bundle)
    assert "ritual: already current" in capsys.readouterr().out


@pytest.mark.parametrize("target", ["claude-code", "claude-desktop", "opencode", "dsh", "antigravity"])
def test_harness_targets_install_the_ritual_only_into_an_existing_agents_md(repo, target, capsys):
    root, bundle = repo
    assert run_integrate(target, bundle) == 0
    assert not (root / "AGENTS.md").exists()
    assert "no AGENTS.md" in capsys.readouterr().out
    (root / "AGENTS.md").write_text("# A\n", encoding="utf-8")
    assert run_integrate(target, bundle) == 0
    assert RITUAL_BEGIN_PREFIX in (root / "AGENTS.md").read_text(encoding="utf-8")


def test_integrate_dry_run_names_the_ritual_without_writing(repo, capsys):
    root, bundle = repo
    (root / "AGENTS.md").write_text("# A\n", encoding="utf-8")
    run_integrate("agents-md", bundle, dry_run=True)
    assert "ritual" in capsys.readouterr().out
    assert (root / "AGENTS.md").read_text(encoding="utf-8") == "# A\n"


def test_compile_never_touches_the_ritual_block(repo):
    root, bundle = repo
    run_integrate("agents-md", bundle)
    agents = root / "AGENTS.md"
    before = agents.read_text(encoding="utf-8")
    run_compile(bundle, full=True)
    after = agents.read_text(encoding="utf-8")
    start, end = after.index(RITUAL_BEGIN_PREFIX), after.index(RITUAL_END_MARKER)
    assert after[start:end] == before[before.index(RITUAL_BEGIN_PREFIX):before.index(RITUAL_END_MARKER)]


# -- integrate resolves the bundle from brainpick.toml, honours --target, quotes YAML --


NASTY = 'Use when: brewing # coffee, "quoted" and more'


@pytest.fixture
def toml_repo(tmp_path):
    """--root holds brainpick.toml; the bundle is a subdir (`_brain`); two skill
    pages, only one exported; the exported description needs YAML quoting."""
    (tmp_path / ".git").mkdir()
    (tmp_path / "brainpick.toml").write_text('[bundle]\nroot = "_brain"\n', encoding="utf-8")
    skills = tmp_path / "_brain" / "skills"
    skills.mkdir(parents=True)
    for name, extra in (("exported", f'export: agent-skill\ndescription: {json.dumps(NASTY)}\n'),
                        ("private", "")):
        (skills / f"{name}.md").write_text(
            f"---\ntype: skill\ntitle: {name.title()}\n{extra}---\n# {name.title()}\n", encoding="utf-8")
    run_compile(tmp_path)
    return tmp_path


def test_integrate_finds_exported_skills_via_the_config_root(toml_repo, capsys):
    assert run_integrate("claude-code", toml_repo) == 0
    skills = toml_repo / ".claude" / "skills"
    assert (skills / "exported" / "SKILL.md").is_file()
    assert not (skills / "private").exists()


def test_integrate_target_redirects_skill_and_stubs(toml_repo, tmp_path_factory, capsys):
    target = tmp_path_factory.mktemp("home-skills")
    assert run_integrate("claude-code", toml_repo, skills_dir=target) == 0
    assert (target / "exported" / "SKILL.md").is_file()
    assert (target / "brainpick" / "SKILL.md").is_file()
    assert not (target / "private").exists()
    assert not (toml_repo / ".claude").exists()


def test_stub_frontmatter_is_valid_yaml_for_awkward_descriptions(toml_repo):
    run_integrate("claude-code", toml_repo)
    text = (toml_repo / ".claude" / "skills" / "exported" / "SKILL.md").read_text(encoding="utf-8")
    meta = yaml.safe_load(text.split("---", 2)[1])
    assert meta == {"name": "exported", "description": NASTY}
    for tricky in ('"starts with a quote', "ends with colon:", "- dash", "ä: ö # å", "[x]"):
        fm = render_skill_stub({"path": "skills/x.md", "title": "X", "description": tricky}).split("---", 2)[1]
        assert yaml.safe_load(fm)["description"] == tricky


def test_stub_name_and_blank_description_stay_valid_yaml():
    fm = render_skill_stub({"path": "skills/yes.md", "title": "Yes", "description": "  \n "}).split("---", 2)[1]
    assert yaml.safe_load(fm) == {"name": "yes", "description": "Yes"}


def test_integrate_target_rejected_for_agents_md(toml_repo, tmp_path):
    assert run_integrate("agents-md", toml_repo, skills_dir=tmp_path) == 1


def test_integrate_never_overwrites_a_skill_it_did_not_write(toml_repo, tmp_path_factory, capsys):
    target = tmp_path_factory.mktemp("home-skills")
    own = target / "exported" / "SKILL.md"
    own.parent.mkdir()
    own.write_text("---\nname: exported\n---\nhand-written\n", encoding="utf-8")
    assert run_integrate("claude-code", toml_repo, skills_dir=target) == 0
    assert own.read_text(encoding="utf-8").endswith("hand-written\n")
    assert "not written by brainpick" in capsys.readouterr().out


def test_stub_flattens_yaml_line_break_characters():
    fm = render_skill_stub({"path": "skills/x.md", "title": "X", "description": "a\x85b\u2028c"}).split("---", 2)[1]
    assert yaml.safe_load(fm)["description"] == "a b c"


# -- modular harness registry: antigravity, claude-desktop, dsh, --link ------------


def test_harness_registry_exposes_modular_adapters():
    from brainpick.harnesses import HARNESSES, get_harness

    for name in ("claude-code", "claude-desktop", "opencode", "dsh", "antigravity"):
        adapter = get_harness(name)
        assert adapter is not None and adapter.name == name
        assert name in HARNESSES


def test_integrate_antigravity_writes_skill_and_prints_mcp_and_hooks(toml_repo, capsys):
    assert run_integrate("antigravity", toml_repo) == 0
    skill = toml_repo / SKILL_DESTINATIONS["antigravity"]
    assert skill.read_text(encoding="utf-8") == CANONICAL.read_text(encoding="utf-8")
    assert (toml_repo / ".agents" / "skills" / "exported" / "SKILL.md").is_file()
    out = capsys.readouterr().out
    assert "mcp_config.json" in out
    assert '"mcpServers"' in out
    assert "hooks.json" in out
    assert "SessionStart" in out and "PreToolUse" in out
    assert "grep_search|find_by_name" in out
    assert "printf '%s" in out
    assert "decision" in out and "allow" in out


def test_integrate_claude_desktop_skips_repo_skill_by_default_and_prints_config(toml_repo, tmp_path_factory, capsys):
    assert run_integrate("claude-desktop", toml_repo) == 0
    assert not (toml_repo / ".claude").exists()
    out = capsys.readouterr().out
    assert "claude_desktop_config.json" in out
    assert '"mcpServers"' in out

    # --link without --target warns clearly
    assert run_integrate("claude-desktop", toml_repo, symlink=True) == 0
    assert "--link has no effect" in capsys.readouterr().out

    # With explicit --target, claude-desktop still writes the skill + stubs there.
    target = tmp_path_factory.mktemp("desktop-skills")
    assert run_integrate("claude-desktop", toml_repo, skills_dir=target) == 0
    assert (target / "brainpick" / "SKILL.md").is_file()
    assert (target / "exported" / "SKILL.md").is_file()


def test_integrate_link_symlinks_skill_across_harnesses_and_guards_existing_files(repo, tmp_path_factory, capsys):
    from brainpick.cli import main

    root, bundle = repo
    assert run_integrate("antigravity", bundle, symlink=True, dry_run=True) == 0
    assert not (root / ".agents").exists()

    assert main(["integrate", "antigravity", "--root", str(bundle), "--link"]) == 0
    dest = root / SKILL_DESTINATIONS["antigravity"]
    assert dest.is_symlink()
    assert dest.resolve() == skill_path().resolve()
    # Idempotent on re-run
    assert run_integrate("antigravity", bundle, symlink=True) == 0
    assert dest.is_symlink()

    # agents-md rejects --link
    assert run_integrate("agents-md", bundle, symlink=True) == 1
    assert "--target/--link do not apply to agents-md" in capsys.readouterr().out

    # Never overwrites a hand-written brainpick/SKILL.md (with or without --link)
    custom_target = tmp_path_factory.mktemp("custom-skills")
    hand = custom_target / "brainpick" / "SKILL.md"
    hand.parent.mkdir(parents=True)
    hand.write_text("# My custom hand-written skill\n", encoding="utf-8")
    assert run_integrate("antigravity", bundle, skills_dir=custom_target, symlink=True) == 0
    assert not hand.is_symlink()
    assert hand.read_text(encoding="utf-8") == "# My custom hand-written skill\n"
    assert "not written by brainpick" in capsys.readouterr().out

    # Refuses to unlink a directory at brainpick/SKILL.md
    dir_target = tmp_path_factory.mktemp("dir-skills")
    (dir_target / "brainpick" / "SKILL.md").mkdir(parents=True)
    assert run_integrate("antigravity", bundle, skills_dir=dir_target, symlink=True) == 1
    assert "is a directory" in capsys.readouterr().out


def test_integrate_stub_skips_dangling_symlink(toml_repo, tmp_path_factory, capsys):
    outside = tmp_path_factory.mktemp("outside")
    escape_target = outside / "outside-write.md"
    stub_target = tmp_path_factory.mktemp("stub-skills")
    dangling = stub_target / "exported" / "SKILL.md"
    dangling.parent.mkdir(parents=True)
    dangling.symlink_to(escape_target)
    assert run_integrate("claude-code", toml_repo, skills_dir=stub_target) == 0
    assert not escape_target.exists()
    assert "is a symlink" in capsys.readouterr().out


def test_antigravity_native_plugin_files_are_valid_json_and_hook_emits_valid_json():
    import subprocess

    plugin_dir = REPO_ROOT / "integrations" / "antigravity"
    manifest = json.loads((plugin_dir / "plugin.json").read_text(encoding="utf-8"))
    mcp = json.loads((plugin_dir / "mcp_config.json").read_text(encoding="utf-8"))
    hooks = json.loads((plugin_dir / "hooks.json").read_text(encoding="utf-8"))
    assert manifest["name"] == "brainpick"
    assert "brainpick" in mcp["mcpServers"]
    assert "brainpick" in hooks and "PreToolUse" in hooks["brainpick"]
    pre_cmd = hooks["brainpick"]["PreToolUse"][0]["hooks"][0]["command"]
    out = subprocess.check_output(["sh", "-c", pre_cmd], text=True)
    payload = json.loads(out)
    assert payload["decision"] == "allow"
    assert "brain_search" in payload["reason"]

