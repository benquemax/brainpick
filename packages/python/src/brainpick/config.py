"""brainpick.toml layered under brainpick.local.toml (spec/80): defaults when
absent, the machine-local layer deep-merged over the shared one, env overrides
on top, unknown keys warn."""
from __future__ import annotations

import os
import secrets
import warnings
from dataclasses import dataclass, field
from pathlib import Path
from typing import Mapping

try:
    import tomllib
except ModuleNotFoundError:  # pragma: no cover - Python 3.10
    import tomli as tomllib

CONFIG_FILE = "brainpick.toml"              # shared, versioned bundle policy
LOCAL_CONFIG_FILE = "brainpick.local.toml"  # machine-local endpoints — gitignored

_TRUTHY = {"1", "true", "yes", "on"}
_FALSY = {"0", "false", "no", "off"}

_BUNDLE_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789"
_BUNDLE_ID_LENGTH = 21


def generate_bundle_id() -> str:
    """A random opaque `[bundle] id` (spec/80): 21-char nanoid-style [a-z0-9],
    minted once by `brainpick init` and committed with the bundle — an address,
    never a credential. No cross-engine determinism is required (a bundle gets
    exactly one id, minted by whichever engine's init ran first)."""
    return "".join(secrets.choice(_BUNDLE_ID_ALPHABET) for _ in range(_BUNDLE_ID_LENGTH))


@dataclass
class BundleConfig:
    root: str = "."
    include: list[str] = field(default_factory=lambda: ["**/*.md"])
    exclude: list[str] = field(default_factory=list)
    id: str = ""  # minted by `brainpick init`; absent ("") on bundles that predate this key


@dataclass
class IndexConfig:
    mode: str = "section"
    file: str = "index.md"


@dataclass
class ServeConfig:
    host: str = "127.0.0.1"
    port: int = 4747
    transports: list[str] = field(default_factory=lambda: ["streamable-http"])
    watch: bool = True
    writes: str = "guarded"
    git: str = "off"    # off | status | sync | contribute | push — the sync tools (spec/100, spec/105)
    token: str = ""
    max_asset_bytes: int = 8388608  # 8 MiB — the POST /api/assets upload cap (spec/50)


@dataclass
class ValidateConfig:
    henxels: str = "auto"


@dataclass
class UpdateConfig:
    """[update] — the proactive new-version notice (spec/80). `check = false`
    keeps an air-gapped or private machine off the registry for good."""

    check: bool = True


@dataclass
class UiConfig:
    """[ui] — presentation policy the engine ships to the browser via /api/status
    (spec/50, spec/80), so the client stops guessing from the GPU tier."""

    max_nodes_mobile: int = 8000   # node cap the web UI applies on mobile/weak GPUs
    default_mode: str = "cosmos"   # cosmos | brain — the view the UI opens in


@dataclass
class ModulesConfig:
    vectors: str = "auto"           # auto | on | off — T2 (spec/30)
    graph: str = "on"               # on (default, "algorithmic" also accepted) | auto | off — T3 (spec/40)
    similarity_gaps: str = "auto"   # auto (on iff T2 fresh) | on | off — the gap-detector (spec/45)
    ui: bool = True


@dataclass
class SimilarityGapsConfig:
    """[similarity_gaps] — tuning knobs for the gap-detector (spec/45). Shared
    bundle policy, not curatorial (dismissals live in
    similarity-gaps-allowlist.toml instead)."""

    threshold: float = 0.75  # minimum cosine similarity to report a pair
    max_pairs: int = 50      # cap on reported pairs, highest score first


BRAIN_AUDIENCES = ("personal", "team", "public")


@dataclass
class HalfLifeConfig:
    """[half_life] — the ranking factor that fades stale docs (spec/50, spec/80):
    `default` days for the bundle (0 = nothing fades), `folders` a bundle-relative
    folder → days table where the longest matching prefix wins; a doc's own
    frontmatter `half_life` beats both."""

    default: float = 0.0
    folders: dict[str, float] = field(default_factory=dict)


@dataclass
class BrainConfig:
    """[brain] — the bundle declares itself a brain (spec/85): an opinionated OKF
    bundle that is an agent's memory. Absent section → a wiki, not a brain."""

    format: int = 0             # brain-format version; 0 = not a brain
    origin: str = ""            # canonical git URL — a lookup key, never the identity ([bundle] id is)
    audience: str = "personal"  # personal | team | public — who this brain is written for
    readers: list[str] = field(default_factory=list)  # for team: the assumed readers
    # spec/105: the pages a contributor reads first (bundle-relative) — carried as
    # read_first on every brain_contribute; falls back to CONTRIBUTING.md / conventions
    contributing: list[str] = field(default_factory=list)

    @property
    def is_brain(self) -> bool:
        return self.format > 0


@dataclass
class EmbeddingConfig:
    kind: str = ""      # ollama | openai-compatible | openai | fastembed | mock (test hook)
    endpoint: str = ""
    model: str = ""
    dim: int = 0        # 0 = unknown; discovered from the first embedding response
    timeout: int = 1800  # whole seconds per batch — a slow backend is still a backend (spec/30)


@dataclass
class ExtractionConfig:
    """[models.extraction] — the chat model that powers T3 and doubles as the
    merge resolver for stale brain_writes (spec/70)."""

    kind: str = ""         # ollama | openai-compatible | mock (test hook)
    endpoint: str = ""
    model: str = ""
    api_key_env: str = ""  # names an env var holding the key — never the key itself


@dataclass
class ModelsConfig:
    embedding: EmbeddingConfig = field(default_factory=EmbeddingConfig)
    extraction: ExtractionConfig = field(default_factory=ExtractionConfig)


@dataclass
class AgentConfig:
    """[agent] — optional config-level persona and always-on instructions files.
    Never compiled, indexed, or vectorized; injected via MCP instructions and
    per-harness native rules/includes when the referenced files exist."""

    persona: str = ""
    instructions: str = ""


@dataclass
class Config:
    spec: str = "0.1"
    bundle: BundleConfig = field(default_factory=BundleConfig)
    index: IndexConfig = field(default_factory=IndexConfig)
    modules: ModulesConfig = field(default_factory=ModulesConfig)
    models: ModelsConfig = field(default_factory=ModelsConfig)
    serve: ServeConfig = field(default_factory=ServeConfig)
    ui: UiConfig = field(default_factory=UiConfig)
    validate: ValidateConfig = field(default_factory=ValidateConfig)
    update: UpdateConfig = field(default_factory=UpdateConfig)
    similarity_gaps: SimilarityGapsConfig = field(default_factory=SimilarityGapsConfig)
    brain: BrainConfig = field(default_factory=BrainConfig)
    half_life: HalfLifeConfig = field(default_factory=HalfLifeConfig)
    agent: AgentConfig = field(default_factory=AgentConfig)


_SECTIONS = ("bundle", "index", "modules", "serve", "ui", "validate", "update", "similarity_gaps",
             "brain", "half_life", "agent")
_MODEL_TABLES = ("embedding", "extraction")
# [models.*] tables are nested and handled separately below.
_KNOWN_TOP = {"spec", "models", *_SECTIONS}


def _folders_table(value) -> dict[str, float]:
    """`[half_life.folders]`: folder → days; non-numeric values are dropped, keys
    lose any trailing slash (spec/80)."""
    if not isinstance(value, dict):
        return {}
    table: dict[str, float] = {}
    for key, days in value.items():
        if isinstance(days, bool):
            continue
        try:
            table[str(key).strip().strip("/")] = float(days)
        except (TypeError, ValueError):
            continue
    return table


def _coerce(current, value):
    """Nudge a TOML value toward the default's type; forgiving, never raising."""
    if isinstance(current, dict):
        return _folders_table(value)
    if isinstance(current, bool):
        if isinstance(value, bool):
            return value
        return str(value).strip().lower() in _TRUTHY
    if isinstance(current, int):
        try:
            return int(value)
        except (TypeError, ValueError):
            return current
    if isinstance(current, float):
        try:
            return float(value)
        except (TypeError, ValueError):
            return current
    if isinstance(current, list):
        if isinstance(value, list):
            return [str(v) for v in value]
        return [str(value)]
    return str(value)


def _from_env(current, raw: str):
    if isinstance(current, dict):  # `folder=days,folder=days`
        pairs = (part.partition("=") for part in raw.split(",") if "=" in part)
        return _folders_table({k.strip(): v.strip() for k, _, v in pairs})
    if isinstance(current, bool):
        lowered = raw.strip().lower()
        if lowered in _TRUTHY:
            return True
        if lowered in _FALSY:
            return False
        return current
    if isinstance(current, int):
        try:
            return int(raw)
        except ValueError:
            return current
    if isinstance(current, float):
        try:
            return float(raw)
        except ValueError:
            return current
    if isinstance(current, list):
        return [part.strip() for part in raw.split(",") if part.strip()]
    return raw


def config_layers(root: str | Path) -> list[Path]:
    """The layer files present at root, weakest first (spec/80 precedence)."""
    root = Path(root)
    return [root / name for name in (CONFIG_FILE, LOCAL_CONFIG_FILE) if (root / name).is_file()]


def _deep_merge(base: dict, overlay: dict) -> dict:
    """Tables merge recursively; scalars and lists replace (spec/80 layering)."""
    merged = dict(base)
    for key, value in overlay.items():
        if isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key] = _deep_merge(merged[key], value)
        else:
            merged[key] = value
    return merged


def _warn_unknown(filename: str, data: dict, defaults: Config) -> None:
    """Per-layer unknown-key warnings — a newer brainpick's config never bricks this one."""
    for key in data:
        if key not in _KNOWN_TOP:
            warnings.warn(f"{filename}: unknown key '{key}' — ignored", stacklevel=3)
    for section_name in _SECTIONS:
        table = data.get(section_name)
        if not isinstance(table, dict):
            continue
        section = getattr(defaults, section_name)
        for key in table:
            if not hasattr(section, key):
                warnings.warn(f"{filename}: unknown key [{section_name}] {key} — ignored",
                              stacklevel=3)
    models = data.get("models")
    if not isinstance(models, dict):
        return
    for table_name, table in models.items():
        if table_name not in _MODEL_TABLES:
            warnings.warn(f"{filename}: unknown table [models.{table_name}] — ignored", stacklevel=3)
            continue
        if not isinstance(table, dict):
            continue
        model = getattr(defaults.models, table_name)
        for key in table:
            if not hasattr(model, key):
                warnings.warn(f"{filename}: unknown key [models.{table_name}] {key} — ignored",
                              stacklevel=3)


def _read_layers(root: Path, defaults: Config) -> dict:
    data: dict = {}
    found = False
    for path in (root / CONFIG_FILE, root / LOCAL_CONFIG_FILE):
        if not path.is_file():
            continue
        found = True
        try:
            layer = tomllib.loads(path.read_text(encoding="utf-8"))
        except tomllib.TOMLDecodeError as error:
            warnings.warn(f"{path.name} is not valid TOML ({error}) — layer ignored", stacklevel=3)
            continue
        _warn_unknown(path.name, layer, defaults)
        data = _deep_merge(data, layer)
    if not found:
        _warn_misaimed_root(root)
    return data


def _warn_misaimed_root(root: Path) -> None:
    """spec/80: no config layer at `root`, but the parent's brainpick.toml declares
    this very directory as its bundle — the user aimed --root at the bundle instead
    of the config and is about to compile with defaults. Warn, never walk upward
    (an intentional --root at a zero-config folder must stay silent)."""
    root = root.resolve()
    parent = root.parent
    if parent == root:
        return
    parent_config = parent / CONFIG_FILE
    if not parent_config.is_file():
        return
    try:
        declared = tomllib.loads(parent_config.read_text(encoding="utf-8")).get("bundle", {}).get("root")
    except tomllib.TOMLDecodeError:
        return
    if not isinstance(declared, str) or (parent / declared).resolve() != root:
        return
    warnings.warn(
        f"no {CONFIG_FILE} at {root} — using defaults; {parent_config} declares this "
        f"directory as its bundle root: did you mean --root {parent}?",
        stacklevel=4,
    )


def resolve_graph_backend(config: Config) -> str:
    """`[modules] graph` → the backend T3 will use: "algorithmic" | "extract" |
    "off" (spec/80). "extract" means an extraction backend is configured via
    [models.extraction] — today that is only the "mock" test hook (no real
    extractor ships; kept as the KGBackend seam for a future one, spec/40).
    "auto"/"on" resolve conditionally: "extract" when [models.extraction] is
    configured, else "algorithmic". Explicit "algorithmic" is deterministic —
    always algorithmic, ignoring [models.extraction] (a bundle may configure
    that purely for brain_write's merge resolver, spec/70, with no intent to
    touch T3). An unknown value (including the removed "lightrag") falls back
    to the algorithmic default (forgiving, like unknown keys)."""
    mode = str(config.modules.graph or "").strip().lower()
    if mode == "off":
        return "off"
    if mode in ("auto", "on"):
        return "extract" if config.models.extraction.kind else "algorithmic"
    return "algorithmic"


def resolve_bundle(root: str | Path, env: Mapping[str, str] | None = None) -> tuple[Path, Config]:
    """`--root` the way spec/80 means it: load the config layers at `root`, then
    return the bundle they govern — `root / [bundle] root` — together with the config.
    The single resolver behind compile, check-fresh, the query mirrors, mcp, serve,
    doctor and auth, so a repo-root brainpick.toml pointing at a subdirectory bundle
    means the same thing to every command."""
    root = Path(root).resolve()
    config = load_config(root, env)
    return (root / config.bundle.root).resolve(), config


def load_config(root: str | Path, env: Mapping[str, str] | None = None) -> Config:
    """<root>/brainpick.toml deep-merged under brainpick.local.toml; absent files
    mean all defaults (zero-config bundles); env (`BRAINPICK_*`) beats both layers."""
    root = Path(root)
    env = os.environ if env is None else env
    config = Config()

    data = _read_layers(root, config)
    if "spec" in data:
        config.spec = str(data["spec"])

    for section_name in _SECTIONS:
        section = getattr(config, section_name)
        table = data.get(section_name)
        if not isinstance(table, dict):
            continue
        for key, value in table.items():
            if hasattr(section, key):
                setattr(section, key, _coerce(getattr(section, key), value))

    models = data.get("models")
    if isinstance(models, dict):
        for table_name in _MODEL_TABLES:
            table = models.get(table_name)
            if not isinstance(table, dict):
                continue
            model = getattr(config.models, table_name)
            for key, value in table.items():
                if hasattr(model, key):
                    setattr(model, key, _coerce(getattr(model, key), value))

    for section_name in _SECTIONS:
        section = getattr(config, section_name)
        for key in vars(section):
            raw = env.get(f"BRAINPICK_{section_name.upper()}_{key.upper()}")
            if raw is not None:
                setattr(section, key, _from_env(getattr(section, key), raw))

    for table_name in _MODEL_TABLES:
        model = getattr(config.models, table_name)
        for key in vars(model):
            raw = env.get(f"BRAINPICK_MODELS_{table_name.upper()}_{key.upper()}")
            if raw is not None:
                setattr(model, key, _from_env(getattr(model, key), raw))

    if config.brain.audience not in BRAIN_AUDIENCES:
        warnings.warn(f"[brain] audience '{config.brain.audience}' is not one of "
                      f"{', '.join(BRAIN_AUDIENCES)} — using 'personal'", stacklevel=2)
        config.brain.audience = "personal"

    return config
