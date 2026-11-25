/** brainpick.toml (spec/80): defaults when absent, env overrides, unknown keys warn.
 * Layering: brainpick.local.toml (machine-local endpoints) deep-merges over the
 * shared file — precedence CLI > env > local.toml > toml > defaults. */
import { randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { parse as parseToml } from "smol-toml";

const TRUTHY = new Set(["1", "true", "yes", "on"]);
const FALSY = new Set(["0", "false", "no", "off"]);

const BUNDLE_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const BUNDLE_ID_LENGTH = 21;

/** A random opaque `[bundle] id` (spec/80): 21-char nanoid-style [a-z0-9],
 * minted once by `brainpick init` and committed with the bundle — an address,
 * never a credential. No cross-engine determinism is required (a bundle gets
 * exactly one id, minted by whichever engine's init ran first). */
export function generateBundleId(): string {
  const bytes = randomBytes(BUNDLE_ID_LENGTH);
  let id = "";
  for (let i = 0; i < BUNDLE_ID_LENGTH; i++) id += BUNDLE_ID_ALPHABET[bytes[i]! % BUNDLE_ID_ALPHABET.length];
  return id;
}

export interface BundleConfig {
  root: string;
  include: string[];
  exclude: string[];
  id: string; // minted by `brainpick init`; absent ("") on bundles that predate this key
}

export interface IndexConfig {
  mode: string;
  file: string;
}

export interface ServeConfig {
  host: string;
  port: number;
  transports: string[];
  watch: boolean;
  writes: string;
  git: string; // off | status | sync | contribute | push — the sync tools (spec/100, spec/105)
  token: string;
  max_asset_bytes: number; // 8 MiB default — the POST /api/assets upload cap (spec/50)
}

export interface ValidateConfig {
  henxels: string;
}

/** [update] — the proactive new-version notice (spec/80). `check = false`
 * keeps an air-gapped or private machine off the registry for good. */
export interface UpdateConfig {
  check: boolean;
}

export interface UiConfig {
  max_nodes_mobile: number; // node cap the web UI applies on mobile/weak GPUs
  default_mode: string; // cosmos | brain — the view the UI opens in (spec/80)
}

export interface ModulesConfig {
  vectors: string; // auto | on | off — T2 (spec/30)
  graph: string; // on (default, "algorithmic" also accepted) | auto | off — T3 (spec/40)
  similarity_gaps: string; // auto (on iff T2 fresh) | on | off — the gap-detector (spec/45)
  ui: boolean;
}

/** [similarity_gaps] — tuning knobs for the gap-detector (spec/45). Shared
 * bundle policy, not curatorial (dismissals live in
 * similarity-gaps-allowlist.toml instead). */
export interface SimilarityGapsConfig {
  threshold: number; // minimum cosine similarity to report a pair
  max_pairs: number; // cap on reported pairs, highest score first
}

export interface EmbeddingConfig {
  kind: string; // ollama | openai-compatible | openai | fastembed | mock (test hook)
  endpoint: string;
  model: string;
  dim: number; // 0 = unknown; discovered from the first embedding response
  timeout: number; // whole seconds per batch — a slow backend is still a backend (spec/30)
}

export interface ExtractionConfig {
  kind: string; // ollama | openai-compatible — T3's model, doubles as the merge resolver
  endpoint: string;
  model: string;
  api_key_env: string; // names an env var, never a key (spec/80)
}

export interface ModelsConfig {
  embedding: EmbeddingConfig;
  extraction: ExtractionConfig;
}

export const BRAIN_AUDIENCES = ["personal", "team", "public"] as const;

/** [brain] — the bundle declares itself a brain (spec/85): an opinionated OKF
 * bundle that is an agent's memory. Absent section → a wiki, not a brain. */
export interface BrainConfig {
  format: number; // brain-format version; 0 = not a brain
  origin: string; // canonical git URL — a lookup key, never the identity ([bundle] id is)
  audience: string; // personal | team | public — who this brain is written for
  readers: string[]; // for team: the assumed readers
  contributing: string[]; // spec/105: pages a contributor reads first (bundle-relative)
}

/** [half_life] — the ranking factor that fades stale docs (spec/50, spec/80):
 * `default` days for the bundle (0 = nothing fades), `folders` a bundle-relative
 * folder → days table where the longest matching prefix wins; a doc's own
 * frontmatter `half_life` beats both. */
export interface HalfLifeConfig {
  default: number;
  folders: Record<string, number>;
}

/** [agent] — optional config-level persona and always-on instructions files.
 * Never compiled, indexed, or vectorized; injected via MCP instructions and
 * per-harness native rules/includes when the referenced files exist. */
export interface AgentConfig {
  persona: string;
  instructions: string;
}

export function isBrain(config: Config): boolean {
  return config.brain.format > 0;
}

export interface Config {
  spec: string;
  bundle: BundleConfig;
  index: IndexConfig;
  modules: ModulesConfig;
  models: ModelsConfig;
  serve: ServeConfig;
  ui: UiConfig;
  validate: ValidateConfig;
  update: UpdateConfig;
  similarity_gaps: SimilarityGapsConfig;
  brain: BrainConfig;
  half_life: HalfLifeConfig;
  agent: AgentConfig;
}

export function defaultConfig(): Config {
  return {
    spec: "0.1",
    bundle: { root: ".", include: ["**/*.md"], exclude: [], id: "" },
    index: { mode: "section", file: "index.md" },
    modules: { vectors: "auto", graph: "on", similarity_gaps: "auto", ui: true },
    models: {
      embedding: { kind: "", endpoint: "", model: "", dim: 0, timeout: 1800 },
      extraction: { kind: "", endpoint: "", model: "", api_key_env: "" },
    },
    serve: {
      host: "127.0.0.1",
      port: 4747,
      transports: ["streamable-http"],
      watch: true,
      writes: "guarded",
      git: "off",
      token: "",
      max_asset_bytes: 8388608,
    },
    ui: { max_nodes_mobile: 8000, default_mode: "cosmos" },
    validate: { henxels: "auto" },
    update: { check: true },
    similarity_gaps: { threshold: 0.75, max_pairs: 50 },
    brain: { format: 0, origin: "", audience: "personal", readers: [], contributing: [] },
    half_life: { default: 0, folders: {} },
    agent: { persona: "", instructions: "" },
  };
}

const SECTIONS = [
  "bundle",
  "index",
  "modules",
  "serve",
  "ui",
  "validate",
  "update",
  "similarity_gaps",
  "brain",
  "half_life",
  "agent",
] as const;
// [models.*] tables are nested and handled separately below.
const KNOWN_TOP = new Set(["spec", "models", ...SECTIONS]);

type SectionValue = string | number | boolean | string[] | Record<string, number>;

function isFolderTable(value: SectionValue): value is Record<string, number> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `[half_life.folders]`: folder → days; non-numeric values are dropped, keys
 * lose any trailing slash (spec/80). Python float() semantics. */
function foldersTable(value: unknown): Record<string, number> {
  if (!isTable(value)) return {};
  const table: Record<string, number> = {};
  for (const [key, days] of Object.entries(value)) {
    if (typeof days === "boolean") continue;
    let parsed: number | null = null;
    if (typeof days === "number" && Number.isFinite(days)) parsed = days;
    else if (typeof days === "bigint") parsed = Number(days);
    else if (typeof days === "string" && days.trim() !== "" && Number.isFinite(Number(days))) parsed = Number(days);
    if (parsed === null) continue;
    table[key.trim().replace(/^\/+|\/+$/g, "")] = parsed;
  }
  return table;
}
type Warn = (message: string) => void;

/** Python `str()` over the plausible TOML scalar types. */
function pyStrOf(value: unknown): string {
  if (typeof value === "boolean") return value ? "True" : "False";
  return String(value);
}

/** Nudge a TOML value toward the default's type; forgiving, never raising. */
function coerce(current: SectionValue, value: unknown): SectionValue {
  if (isFolderTable(current)) return foldersTable(value);
  if (typeof current === "boolean") {
    if (typeof value === "boolean") return value;
    return TRUTHY.has(pyStrOf(value).trim().toLowerCase());
  }
  if (typeof current === "number" && Number.isInteger(current)) {
    // Python int(): numbers truncate, bools are 0/1, strings must be integer literals.
    if (typeof value === "number") return Number.isFinite(value) ? Math.trunc(value) : current;
    if (typeof value === "bigint") return Number(value);
    if (typeof value === "boolean") return value ? 1 : 0;
    if (typeof value === "string" && /^[+-]?\d+$/.test(value.trim())) return parseInt(value.trim(), 10);
    return current;
  }
  if (typeof current === "number") {
    // Python float(): any finite number or a parseable decimal string.
    if (typeof value === "number") return Number.isFinite(value) ? value : current;
    if (typeof value === "bigint") return Number(value);
    if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
      return Number(value);
    }
    return current;
  }
  if (Array.isArray(current)) {
    if (Array.isArray(value)) return value.map(pyStrOf);
    return [pyStrOf(value)];
  }
  return pyStrOf(value);
}

function fromEnv(current: SectionValue, raw: string): SectionValue {
  if (isFolderTable(current)) {
    // `folder=days,folder=days`
    const table: Record<string, unknown> = {};
    for (const part of raw.split(",")) {
      const eq = part.indexOf("=");
      if (eq === -1) continue;
      table[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
    }
    return foldersTable(table);
  }
  if (typeof current === "boolean") {
    const lowered = raw.trim().toLowerCase();
    if (TRUTHY.has(lowered)) return true;
    if (FALSY.has(lowered)) return false;
    return current;
  }
  if (typeof current === "number" && Number.isInteger(current)) {
    if (/^[+-]?\d+$/.test(raw.trim())) return parseInt(raw.trim(), 10);
    return current;
  }
  if (typeof current === "number") {
    return raw.trim() !== "" && Number.isFinite(Number(raw)) ? Number(raw) : current;
  }
  if (Array.isArray(current)) {
    return raw
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== "");
  }
  return raw;
}

function isTable(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function applyTable(
  section: Record<string, SectionValue>,
  table: Record<string, unknown>,
  file: string,
  label: string,
  warn: Warn,
): void {
  for (const [key, value] of Object.entries(table)) {
    if (!Object.prototype.hasOwnProperty.call(section, key)) {
      warn(`${file}: unknown key ${label} ${key} — ignored`);
      continue;
    }
    section[key] = coerce(section[key]!, value);
  }
}

function applyEnv(
  section: Record<string, SectionValue>,
  prefix: string,
  env: Record<string, string | undefined>,
): void {
  for (const key of Object.keys(section)) {
    const raw = env[`${prefix}_${key.toUpperCase()}`];
    if (raw !== undefined) section[key] = fromEnv(section[key]!, raw);
  }
}

const defaultWarn: Warn = (message) => console.warn(message);

const MODEL_TABLES = ["embedding", "extraction"] as const;

/** The shared config plus the machine-local overlay, in merge order. */
export const CONFIG_FILE = "brainpick.toml";
export const LOCAL_CONFIG_FILE = "brainpick.local.toml";

function readToml(path: string, label: string, warn: Warn): Record<string, unknown> | null {
  let text: string | null = null;
  try {
    if (statSync(path).isFile()) text = readFileSync(path, "utf8");
  } catch {
    return null; // absent — this layer contributes nothing
  }
  if (text === null) return null;
  try {
    return parseToml(text);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const consequence = label === CONFIG_FILE ? "using defaults" : "ignoring it";
    warn(`${label} is not valid TOML (${msg}) — ${consequence}`);
    return null;
  }
}

function applyData(config: Config, data: Record<string, unknown>, label: string, warn: Warn): void {
  if ("spec" in data) config.spec = pyStrOf(data["spec"]);
  for (const key of Object.keys(data)) {
    if (!KNOWN_TOP.has(key)) warn(`${label}: unknown key '${key}' — ignored`);
  }

  for (const sectionName of SECTIONS) {
    const section = config[sectionName] as unknown as Record<string, SectionValue>;
    const table = data[sectionName];
    if (!isTable(table)) continue;
    applyTable(section, table, label, `[${sectionName}]`, warn);
  }

  const models = data["models"];
  if (isTable(models)) {
    for (const [tableName, table] of Object.entries(models)) {
      if (!(MODEL_TABLES as readonly string[]).includes(tableName)) {
        warn(`${label}: unknown table [models.${tableName}] — ignored`);
        continue;
      }
      if (!isTable(table)) continue;
      applyTable(
        config.models[tableName as (typeof MODEL_TABLES)[number]] as unknown as Record<string, SectionValue>,
        table,
        label,
        `[models.${tableName}]`,
        warn,
      );
    }
  }
}

/** `[modules] graph` → the backend T3 will use natively: "algorithmic" | "off"
 * (spec/80). Node never extracts (Python's twin resolver has a third
 * "extract" outcome for its `mock` test hook; nothing here reaches that path
 * since there was never a real extractor to delegate to). An unknown value
 * (including the removed "lightrag") falls back to algorithmic (forgiving,
 * like unknown keys). */
export function resolveGraphBackend(config: Config): "off" | "algorithmic" {
  const mode = String(config.modules.graph ?? "").trim().toLowerCase();
  return mode === "off" ? "off" : "algorithmic";
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** spec/80: no config layer at `root`, but the parent's brainpick.toml declares
 * this very directory as its bundle — the user aimed --root at the bundle
 * instead of the config and is about to compile with defaults. Warn, never
 * walk upward (an intentional --root at a zero-config folder stays silent). */
function warnMisaimedRoot(root: string, warn: Warn): void {
  const here = resolve(root);
  const parent = dirname(here);
  if (parent === here) return;
  const parentConfig = join(parent, CONFIG_FILE);
  if (!isFile(parentConfig)) return;
  let declared: unknown;
  try {
    const bundle = parseToml(readFileSync(parentConfig, "utf8"))["bundle"];
    declared = isTable(bundle) ? bundle["root"] : undefined;
  } catch {
    return;
  }
  if (typeof declared !== "string" || resolve(parent, declared) !== here) return;
  warn(
    `no ${CONFIG_FILE} at ${here} — using defaults; ${parentConfig} declares this ` +
      `directory as its bundle root: did you mean --root ${parent}?`,
  );
}

/** Read <root>/brainpick.toml, deep-merge <root>/brainpick.local.toml over it
 * (spec/80 layering), then apply env overrides; absent files mean all defaults
 * (zero-config bundles). */
export function loadConfig(
  root: string,
  env: Record<string, string | undefined> = process.env,
  warn: Warn = defaultWarn,
): Config {
  const config = defaultConfig();

  let found = false;
  for (const file of [CONFIG_FILE, LOCAL_CONFIG_FILE]) {
    if (isFile(join(root, file))) found = true;
    const data = readToml(join(root, file), file, warn);
    if (data !== null) applyData(config, data, file, warn);
  }
  if (!found) warnMisaimedRoot(root, warn);

  for (const sectionName of SECTIONS) {
    const section = config[sectionName] as unknown as Record<string, SectionValue>;
    applyEnv(section, `BRAINPICK_${sectionName.toUpperCase()}`, env);
  }
  for (const tableName of MODEL_TABLES) {
    applyEnv(
      config.models[tableName] as unknown as Record<string, SectionValue>,
      `BRAINPICK_MODELS_${tableName.toUpperCase()}`,
      env,
    );
  }

  if (!(BRAIN_AUDIENCES as readonly string[]).includes(config.brain.audience)) {
    warn(`[brain] audience '${config.brain.audience}' is not one of ${BRAIN_AUDIENCES.join(", ")} — using 'personal'`);
    config.brain.audience = "personal";
  }

  return config;
}

/** `--root` the way spec/80 means it: load the config layers at `root`, then
 * return `[bundleRoot, config]` where `bundleRoot = resolve(root, config.bundle.root)`. */
export function resolveBundle(
  root: string,
  env: Record<string, string | undefined> = process.env,
  warn: Warn = defaultWarn,
): [string, Config] {
  const configRoot = resolve(root);
  const config = loadConfig(configRoot, env, warn);
  return [resolve(configRoot, config.bundle.root), config];
}
