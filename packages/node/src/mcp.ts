/** MCP tools (spec/70): five verbs, small-model ergonomics, budgets, guarded writes.
 *
 * The payload builders are plain functions over ServeState so they unit-test
 * without a transport; createMcpServer() wraps them in an McpServer (official
 * TS SDK) for stdio and /mcp alike. Ports mcp_server.py — including the spec/70
 * base_sha optimistic concurrency and the stale-write merge ladder (a `merged`
 * three-way / LLM proposal on the 409, at parity with the Python engine).
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { inferConfigRoot, renderAgentPrompt, renderFederatedAgentPrompt } from "./agent-prompt";
import { BEGIN_PREFIX, END_MARKER, topGhosts } from "./compile/t1";
import { todoCounts, type TodoRecord } from "./compile/todos";
import type { DocRecord, GraphStats } from "./compile/t1";
import { ALWAYS_EXCLUDED_DIRS, posixDirname, posixNormpath } from "./core/bundle";
import { cmpStr, sha256Hex } from "./core/canonical";
import { splitFrontmatter } from "./core/frontmatter";
import {
  BrainSet,
  brainLinkFor,
  isCortex,
  parseScope,
  qualify,
  qualifyPaths,
  READ_ONLY,
  relativeRoot,
  skewOf,
  splitQualified,
  unreadableHint,
} from "./federation";
import type { Brain } from "./federation";
import { loadConfig } from "./config";
import { checkFresh, runCompile } from "./compile/pipeline";
import { atomicWrite } from "./core/fs";
import { cpLen, PY_SPACE_CLASS, pyFloatRepr, pyRstrip, pySplitLines, pyStrip } from "./core/pyfmt";
import { detectHenxels, findHenxels, needsShellForScript } from "./detect";
import { makeChat } from "./llm";
import { findBase, resolve as resolveMerge } from "./merge";
import { KNOWN_MODES, runSearch } from "./query/router";
import type { FadedHit } from "./query/half-life";
import type { SearchHit } from "./query/keyword";
import { bfsNeighborhood, jsonable, resolveDoc, type ServeState } from "./serve/state";
import { recompileAndBroadcast } from "./serve/watcher";
import { annotations, contributePayload, submitPayload } from "./contribute";
import { gitStatus, pushBrain, syncBrain } from "./sync";
import { connectableHost, postShow } from "./show-client";
import { VERSION } from "./version";

export const WRITES_OFF_REFUSAL =
  'writes are disabled here — set [serve] writes = "guarded" in brainpick.toml to enable brain_write';
export const CONFLICT_INSTRUCTION =
  "the doc changed since you read it — re-read, reconcile, retry with the new base_sha";

const HEADING = new RegExp(`^(#{1,6}) +([^\\n]+?)[${PY_SPACE_CLASS}]*$`, "u");
const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TS_LINE = /^timestamp:[^\n]*$/m;

// -- the budget yardstick ------------------------------------------------------------

/** Python json.dumps(obj, ensure_ascii=False) — default ", " / ": " separators. */
function pyJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "boolean":
      return value ? "true" : "false";
    case "number":
      return Number.isInteger(value) && !Object.is(value, -0) ? String(value) : pyFloatRepr(value);
    case "bigint":
      return value.toString();
    default:
      break;
  }
  if (Array.isArray(value)) return "[" + value.map(pyJson).join(", ") + "]";
  if (typeof value === "object") {
    return (
      "{" +
      Object.entries(value)
        .map(([k, v]) => JSON.stringify(k) + ": " + pyJson(v))
        .join(", ") +
      "}"
    );
  }
  return JSON.stringify(String(value));
}

/** The budget yardstick: JSON characters / 4 (spec/70). */
export function tokensOf(obj: unknown): number {
  return Math.floor(cpLen(pyJson(obj)) / 4);
}

// -- brain_overview ----------------------------------------------------------------

/** spec/45 — always present, 0 when off/absent, never budget-trimmed (same
 * posture as top_ghosts). */
function similarityGapsOpenCount(root: string): number {
  let data: { pairs?: Array<{ status?: string }> };
  try {
    data = JSON.parse(readFileSync(join(root, ".brainpick", "t1", "similarity-gaps.json"), "utf8"));
  } catch {
    return 0;
  }
  return (data.pairs ?? []).filter((p) => p.status === "open").length;
}

/** The to-do list with the most open items (path tie-break) — where the
 * overview hint points. */
function busiestTodoList(todos: readonly TodoRecord[]): string {
  const perPath = new Map<string, number>();
  for (const item of todos) if (item.status === "open") perPath.set(item.path, (perPath.get(item.path) ?? 0) + 1);
  return [...perPath.entries()].sort((a, b) => b[1] - a[1] || cmpStr(a[0], b[0]))[0]![0];
}

function singleOverview(state: ServeState, budgetTokens?: number | null): Record<string, unknown> {
  const budget = budgetTokens || 800;
  const stats = (state.graph.stats ?? {}) as Partial<GraphStats>;
  const counts: Record<string, number> = {};
  for (const key of ["docs", "edges", "tags", "orphans", "ghosts"] as const) counts[key] = stats[key] ?? 0;

  const groups = new Map<string, DocRecord[]>();
  for (const record of state.records) {
    if (record.reserved) continue;
    const dir = posixDirname(record.path);
    let members = groups.get(dir);
    if (!members) groups.set(dir, (members = []));
    members.push(record);
  }
  const tree: Array<{ group: string; docs: Array<{ path: string; title: string; description: string | null }> }> = [];
  const ordered = [...groups.entries()].sort(
    (a, b) => Number(a[0] !== "") - Number(b[0] !== "") || cmpStr(a[0], b[0]),
  );
  for (const [directory, members] of ordered) {
    const docs = [...members]
      .sort((m, n) => cmpStr(String(m.title), String(n.title)) || cmpStr(m.path, n.path))
      .map((m) => ({ path: m.path, title: m.title, description: m.description }));
    tree.push({ group: directory || "concepts", docs });
  }

  // skills first (spec/85): the procedures the brain already holds, listed apart
  // from the folder tree so an agent sees them before it improvises one
  const skills = state.skills.map((s) => ({
    path: s.path,
    title: s.title,
    description: s.description,
    depends_on: [...s.depends_on],
    tools: [...s.tools],
  }));
  let hint = "brain_search finds docs by keyword; brain_read opens one by path, stem, or title.";
  if (skills.length) {
    hint =
      `${skills.length} skills — read the matching one before improvising a procedure; ` +
      "brain_read on a skill lists its prerequisites and tools. " +
      hint;
  }
  const todoTotals = todoCounts(state.todos);
  if (todoTotals.open) {
    // spec/85 To-do lists: open work is one read away
    hint = `${todoTotals.open} open todos — brain_read '${busiestTodoList(state.todos)}' lists them. ` + hint;
  }
  // conventions lead (spec/85): a rule constrains every other read — only the
  // engine's own notices (update, what's new) go before them
  const conventions = state.conventions.map((c) => ({ path: c.path, title: c.title, description: c.description }));
  if (conventions.length) {
    const n = conventions.length;
    hint = `${n} convention${n === 1 ? "" : "s"} appl${n === 1 ? "ies" : "y"} — read ${n === 1 ? "it" : "them"} before acting. ` + hint;
  }
  const whatsNew = state.whatsNew;
  if (whatsNew) {
    // spec/80 the release ledger: what changed, and what to do
    hint = `What's new — ${whatsNew.hint}. ` + hint;
  }
  const update = state.update;
  if (update) {
    // spec/80: the notice leads the hint — first line of the first call
    hint = `brainpick ${update.latest} is available (you run ${update.current}): ${update.hint}. ` + hint;
  }
  const result: Record<string, unknown> = {
    bundle: basename(state.root),
    counts,
    tiers: state.tiers(),
    ...(update ? { update: { ...update } } : {}),
    ...(whatsNew ? { whats_new: { ...whatsNew } } : {}),
    conventions,
    skills,
    todos: todoTotals,
    tree,
    top_ghosts: topGhosts(state.graph),
    similarity_gaps_open_count: similarityGapsOpenCount(state.root),
    truncated: false,
    hint,
  };
  while (tokensOf(result) > budget && tree.some((group) => group.docs.length > 0)) {
    for (let i = tree.length - 1; i >= 0; i--) {
      if (tree[i]!.docs.length > 0) {
        tree[i]!.docs.pop();
        break;
      }
    }
    result["truncated"] = true;
  }
  if (result["truncated"]) {
    result["tree"] = tree.filter((group) => group.docs.length > 0);
    result["hint"] = "tree trimmed to fit budget_tokens — raise it for the full listing.";
  }
  return result;
}

// -- brain_search ------------------------------------------------------------------

function why(hit: FadedHit, query: string): string {
  let reason = matchReason(hit, query);
  if (hit.faded) {
    // spec/50 Half-life: say why an old page ranks where it does
    const days = Math.trunc(hit.faded.age_days);
    const half = hit.faded.half_life;
    const halfText = Number.isInteger(half) ? `${half} day${half !== 1 ? "s" : ""}` : `${half} days`;
    reason += `; faded (${days} day${days !== 1 ? "s" : ""} old, half-life ${halfText})`;
  }
  return reason;
}

function matchReason(hit: SearchHit, query: string): string {
  const lowered = query.toLowerCase();
  if (String(hit.title).toLowerCase().includes(lowered)) return `title matches '${query}'`;
  if (hit.description && hit.description.toLowerCase().includes(lowered)) {
    return `description mentions '${query}'`;
  }
  if (hit.source === "semantic") return `semantically close to '${query}'`;
  if (hit.source === "graph") return `connected in the entity graph to '${query}'`;
  return hit.snippet ? `body mentions '${query}'` : "keyword match";
}

async function singleSearch(
  state: ServeState,
  query: string,
  mode: unknown = "auto",
  limit: unknown = 8,
  budgetTokens?: number | null,
  now?: Date | null,
): Promise<Record<string, unknown>> {
  const budget = budgetTokens || 1200;
  let requested = String(mode || "auto");
  let note: string | null = null;
  if (!(KNOWN_MODES as readonly string[]).includes(requested)) {
    note = `unknown mode '${requested}' fell back to auto. `;
    requested = "auto";
  }
  let boundedLimit: number;
  if (typeof limit === "number" && Number.isFinite(limit)) {
    boundedLimit = Math.max(1, Math.min(Math.trunc(limit), 50));
  } else if (typeof limit === "string" && /^[+-]?\d+$/.test(limit.trim())) {
    boundedLimit = Math.max(1, Math.min(parseInt(limit.trim(), 10), 50));
  } else {
    boundedLimit = 8;
  }

  const body = await runSearch(
    state.records,
    state.tiers(),
    String(query || ""),
    requested,
    boundedLimit,
    state.semanticFn(),
    state.graphFn(),
    state.graph,
    { halfLife: state.config.half_life, now },
  );
  const raw = body.hits;
  const todoPaths = new Set(state.todos.map((t) => t.path));
  const hits = raw.map((h) => ({
    path: h.path,
    title: h.title,
    description: h.description,
    score: h.score,
    why: why(h, query),
    // spec/70: a to-do list hit answers "still open?" by itself
    ...(todoPaths.has(h.path) ? { todo: todoCounts(state.todos, h.path) } : {}),
  }));
  const result: Record<string, unknown> = {
    hits,
    used_modes: body.used_modes,
    degraded_from: body.degraded_from,
    truncated: false,
    hint: "",
  };
  while (tokensOf(result) > budget && hits.length > 1) {
    hits.pop();
    result["truncated"] = true;
  }
  let hint: string;
  if (result["truncated"]) {
    hint = `${raw.length - hits.length} hits trimmed — raise budget_tokens or sharpen the query.`;
  } else if (hits.length > 0) {
    hint = `brain_read '${hits[0]!.path}' opens the best hit.`;
  } else {
    hint = "no hits — brain_overview lists every doc in the brain.";
  }
  result["hint"] = (note ?? "") + hint;
  return result;
}

// -- brain_read --------------------------------------------------------------------

function loadDoc(state: ServeState, record: DocRecord): [Record<string, unknown>, string] {
  const path = join(state.root, record.path);
  let isFile = false;
  try {
    isFile = statSync(path).isFile();
  } catch {
    isFile = false;
  }
  if (isFile) return splitFrontmatter(readFileSync(path, "utf8"));
  const meta: Record<string, unknown> = {};
  for (const key of ["type", "title", "description", "tags", "timestamp"] as const) {
    const value = record[key];
    if (value && !(Array.isArray(value) && value.length === 0)) meta[key] = value;
  }
  return [meta, record.text];
}

function extractSections(body: string, wanted: readonly unknown[]): string {
  const wantedL = new Set(wanted.map((w) => pyStrip(pyStrip(String(w)).replace(/^#+/, "")).toLowerCase()));
  const kept: string[] = [];
  let keep = false;
  let level = 0;
  for (const line of pySplitLines(body)) {
    const match = HEADING.exec(line);
    if (match) {
      if (wantedL.has(pyStrip(match[2]!).toLowerCase())) {
        keep = true;
        level = match[1]!.length;
      } else if (keep && match[1]!.length <= level) {
        keep = false;
      }
    }
    if (keep) kept.push(line);
  }
  return pyStrip(kept.join("\n")) + (kept.length > 0 ? "\n" : "");
}

/** Python `content[:allowed].rsplit(" ", 1)[0]` over code points. */
function headToLastSpace(content: string, allowed: number): string {
  const arr = [...content];
  const head = arr.length <= allowed ? content : arr.slice(0, allowed).join("");
  const cut = head.lastIndexOf(" ");
  return cut === -1 ? head : head.slice(0, cut);
}

function singleRead(
  state: ServeState,
  doc: string,
  sections?: readonly string[] | null,
  budgetTokens?: number | null,
): Record<string, unknown> {
  const budget = budgetTokens || 2000;
  const [outcome, payload] = resolveDoc(state.records, doc);
  if (outcome === "ambiguous") {
    return {
      disambiguation: (payload as DocRecord[]).map((r) => ({ path: r.path, title: r.title })),
      hint: "several docs match — call brain_read again with one exact path.",
    };
  }
  if (outcome === "miss") {
    return {
      error: `nothing in the brain matches '${doc}'`,
      suggestions: payload,
      hint: "try brain_search, or brain_overview for the full tree.",
    };
  }

  const record = payload as DocRecord;
  const [frontmatter, body] = loadDoc(state, record);
  const outline = pySplitLines(body)
    .filter((line) => HEADING.test(line))
    .map((line) => pyRstrip(line));
  const content = sections && sections.length > 0 ? extractSections(body, sections) : body;
  const result: Record<string, unknown> = {
    path: record.path,
    frontmatter: jsonable(frontmatter),
    outline,
    content,
    neighbors: state.neighborsOf(record.path),
    truncated: false,
    hint: `brain_neighbors '${record.path}' walks the links around this doc.`,
  };
  const skill = state.skillFor(record.path);
  if (skill !== null) {
    // spec/70: prerequisites first, tools are the agent's to run
    result["skill"] = skill;
    const parts: string[] = [];
    if (skill.depends_on.length) parts.push("read depends_on first: " + skill.depends_on.map((d) => d.path).join(", "));
    if (skill.tools.length) {
      parts.push(
        "tools: " + skill.tools.map((t) => t.path).join(", ") + " — run them yourself; brainpick never executes a tool",
      );
    }
    if (parts.length) result["hint"] = parts.join("; ") + ".";
  }
  if (tokensOf(result) > budget) {
    const overhead = tokensOf({ ...result, content: "" });
    const allowed = Math.max(160, (budget - overhead) * 4);
    if (cpLen(content) > allowed) {
      result["content"] = headToLastSpace(content, allowed) + " …";
      result["truncated"] = true;
      result["hint"] = "over budget_tokens — request sections=[…] from the outline for the rest.";
    }
  }
  return result;
}

// -- brain_neighbors ---------------------------------------------------------------

/** The T1 link layer: nearby docs {path,title,description,distance} + edges. */
function linkNeighbors(
  state: ServeState,
  center: string,
  depth: number,
): [Array<Record<string, unknown>>, Array<Record<string, unknown>>] {
  const [distance, rawEdges] = bfsNeighborhood(state.graph, center, depth);
  const info = new Map(state.graph.nodes.map((node) => [node.id, node]));
  const nodes = [...distance.entries()]
    .sort((a, b) => a[1] - b[1] || cmpStr(a[0], b[0]))
    .map(([path, hops]) => ({
      path,
      title: info.get(path)!.title,
      description: info.get(path)!.description,
      distance: hops,
    }));
  const edges = rawEdges.map((e) => ({ source: e.source, target: e.target, kind: e.kind }));
  return [nodes, edges];
}

/** Link nodes key on path, entity nodes on id (spec/40 overlay). */
function nodeKey(node: Record<string, unknown>): string {
  return (node["path"] ?? node["id"]) as string;
}

function singleNeighbors(
  state: ServeState,
  doc: string,
  depth: unknown = 1,
  layer: unknown = "links",
  budgetTokens?: number | null,
): Record<string, unknown> {
  const budget = budgetTokens || 800;
  const [outcome, payload] = resolveDoc(state.records, doc);
  if (outcome === "ambiguous") {
    return {
      disambiguation: (payload as DocRecord[]).map((r) => ({ path: r.path, title: r.title })),
      hint: "several docs match — call brain_neighbors again with one exact path.",
    };
  }
  if (outcome === "miss") {
    return {
      error: `nothing in the brain matches '${doc}'`,
      suggestions: payload,
      hint: "try brain_search first.",
    };
  }
  const center = (payload as DocRecord).path;

  let boundedDepth: number;
  if (typeof depth === "number" && Number.isFinite(depth)) {
    boundedDepth = Math.max(1, Math.min(Math.trunc(depth), 3));
  } else if (typeof depth === "string" && /^[+-]?\d+$/.test(depth.trim())) {
    boundedDepth = Math.max(1, Math.min(parseInt(depth.trim(), 10), 3));
  } else {
    boundedDepth = 1;
  }
  let layerName = String(layer || "links");
  if (layerName !== "links" && layerName !== "entities" && layerName !== "both") layerName = "links";
  let wantEntities = layerName === "entities" || layerName === "both";
  let wantLinks = layerName === "links" || layerName === "both";
  let tagged = layerName === "both";

  let note: string | null = null;
  let degradedFrom: string | null = null;
  if (wantEntities && state.kg === null) {
    // T3 absent: degrade to links, said out loud (spec/70 keeps this behavior)
    degradedFrom = "entities";
    note = "the entities layer needs a T3 export — served links instead. ";
    wantLinks = true;
    wantEntities = false;
    tagged = false;
  }

  const nodes: Array<Record<string, unknown>> = [];
  let edges: Array<Record<string, unknown>> = [];
  if (wantLinks) {
    const [linkNodes, linkEdges] = linkNeighbors(state, center, boundedDepth);
    for (const node of linkNodes) nodes.push(tagged ? { ...node, layer: "links" } : node);
    for (const edge of linkEdges) edges.push(tagged ? { ...edge, layer: "links" } : edge);
  }
  if (wantEntities) {
    const [entityNodes, entityEdges] = state.kg!.neighborEntities(center, boundedDepth);
    for (const node of entityNodes) {
      nodes.push(tagged ? { ...node, layer: "entities" } : { ...node });
    }
    for (const edge of entityEdges) edges.push(tagged ? { ...edge, layer: "entities" } : { ...edge });
  }

  const result: Record<string, unknown> = {
    center,
    nodes,
    edges,
    degraded_from: degradedFrom,
    truncated: false,
    hint: "",
  };
  while (tokensOf(result) > budget && nodes.length > 1) {
    const dropped = nodeKey(nodes.pop()!); // farthest first — nodes are distance-sorted
    edges = edges.filter(
      (e) => ![e["source"], e["target"], e["src"], e["dst"]].includes(dropped),
    );
    result["edges"] = edges;
    result["truncated"] = true;
  }
  let hint: string;
  if (result["truncated"]) {
    hint = "trimmed to fit budget_tokens — raise it or lower depth.";
  } else if (wantEntities && nodes.length === 0) {
    hint = `no entities ground '${center}' — brain_read '${center}' for the doc itself.`;
  } else {
    hint = `brain_read '${center}' for the doc itself.`;
  }
  result["hint"] = (note ?? "") + hint;
  return result;
}

// -- brain_write -------------------------------------------------------------------

export function slugifyDocPath(doc: string): string {
  let base = pyStrip(String(doc)).toLowerCase().replace(/\\/g, "/").replace(/^\/+/, "");
  if (base.endsWith(".md")) base = base.slice(0, -3);
  const parts: string[] = [];
  for (const part of base.split("/")) {
    if (part === "" || part === "." || part === "..") continue;
    const slug = part
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (slug) parts.push(slug);
  }
  return parts.length > 0 ? parts.join("/") + ".md" : "untitled.md";
}

/** (bundle-relative path, null) or (null, instruction) — traversal never escapes. */
export function resolveWritePath(state: ServeState, doc: unknown): [string | null, string | null] {
  const raw = pyStrip(String(doc ?? ""));
  if (!raw) return [null, "give doc a bundle-relative kebab-case path like 'kuun-vaiheet.md'"];
  if (raw.includes("\\")) return [null, `use forward slashes — try '${slugifyDocPath(raw)}'`];
  let rel = raw.replace(/^\/+/, "");
  if (!rel.endsWith(".md")) rel += ".md";
  rel = posixNormpath(rel);
  const parts = rel.split("/");
  if (rel.startsWith("/") || parts.includes("..") || rel === ".") {
    return [null, `'${doc}' escapes the bundle — paths stay inside the bundle root`];
  }
  const rootResolved = resolve(state.root);
  const targetResolved = resolve(state.root, rel);
  if (targetResolved !== rootResolved && !targetResolved.startsWith(rootResolved + sep)) {
    return [null, `'${doc}' escapes the bundle — paths stay inside the bundle root`];
  }
  if (ALWAYS_EXCLUDED_DIRS.has(parts[0]!)) {
    return [null, `'${parts[0]}/' belongs to the machinery — write concept docs elsewhere`];
  }
  const bad = parts.slice(0, -1).filter((p) => !KEBAB.test(p));
  if (!KEBAB.test(parts[parts.length - 1]!.slice(0, -3))) bad.push(parts[parts.length - 1]!);
  if (bad.length > 0) return [null, `'${doc}' is not kebab-case — try '${slugifyDocPath(String(doc))}'`];
  return [rel, null];
}

/** (violation instruction, warning) — respecting [validate] henxels = auto|always|never. */
function runHenxels(state: ServeState, rel: string): [string | null, string | null] {
  const mode = state.config.validate.henxels;
  if (mode === "never") return [null, null];
  const root = state.root;
  // The contract may sit at the bundle root OR at the repo root above it
  // (the brain-template layout: henxels.yaml beside _brain/). Run the check
  // from the contract's own directory so henxels resolves the same rules
  // the pre-commit hook would.
  const contract = detectHenxels(root);
  let hasContract = contract !== null;
  if (!hasContract) {
    try {
      statSync(join(root, ".henxels"));
      hasContract = true;
    } catch {
      hasContract = false;
    }
  }
  if (mode !== "always" && !hasContract) return [null, null];
  const executable = findHenxels();
  if (executable === null) {
    if (mode === "always") {
      return ['[validate] henxels = "always" but the henxels CLI is not installed', null];
    }
    return [null, "henxels not installed — write accepted without contract validation"];
  }
  const cwd = contract !== null ? dirname(contract) : root;
  const target = relative(cwd, join(root, rel));
  const proc = spawnSync(executable, ["check", target], {
    cwd,
    encoding: "utf8",
    timeout: 60_000,
    // .bat/.cmd henxels shims (and the win32 test fixture) hit Node's
    // CVE-2024-27980 EINVAL guard without a shell; argv here is fixed.
    shell: needsShellForScript(executable),
  });
  if (proc.error) {
    if ((proc.error as NodeJS.ErrnoException).code === "ETIMEDOUT") {
      return ["henxels check timed out after 60s — the write was rolled back", null];
    }
    return [`henxels check failed (${proc.error.message})`, null];
  }
  if (proc.status !== 0) {
    const output = pyStrip((proc.stdout ?? "") + (proc.stderr ?? ""));
    return [output || `henxels check failed with exit ${proc.status}`, null];
  }
  return [null, null];
}

/** Refresh (or insert) the frontmatter timestamp without reformatting anything else. */
export function bumpTimestamp(text: string, now: string): string {
  if (text.startsWith("---\n")) {
    const end = text.indexOf("\n---\n", 3);
    if (end !== -1) {
      let frontmatter = text.slice(4, end);
      if (TS_LINE.test(frontmatter)) frontmatter = frontmatter.replace(TS_LINE, `timestamp: ${now}`);
      else frontmatter = frontmatter + `\ntimestamp: ${now}`;
      return "---\n" + frontmatter + "\n---\n" + text.slice(end + 5);
    }
  }
  return `---\ntimestamp: ${now}\n---\n\n` + text;
}

function utcNowSeconds(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** The spec/70 conflict shape — nothing was written. `merged`, when the
 * resolution ladder produced one, is a PROPOSAL and is never auto-applied.
 * Port of mcp_server.conflict_payload; key order matches so tokensOf agrees. */
export async function conflictPayload(
  state: ServeState,
  rel: string,
  previous: Buffer,
  yours: string,
  baseSha: string,
  budgetTokens: number | null,
): Promise<Record<string, unknown>> {
  const budget = budgetTokens || 2000;
  const theirs = previous.toString("utf8");
  const currentSha = sha256Hex(previous);
  const result: Record<string, unknown> = {
    ok: false,
    conflict: true,
    current_sha: currentSha,
    theirs,
    truncated: false,
    instruction: CONFLICT_INSTRUCTION,
    hint: `reconcile against theirs, then brain_write again with base_sha '${currentSha}'.`,
  };
  const proposal = await resolveMerge(
    findBase(state.root, rel, baseSha),
    theirs,
    yours,
    makeChat(state.config.models.extraction),
  );
  if (proposal !== null) {
    result["merged"] = proposal;
    result["hint"] =
      `merged is a ${proposal.strategy} proposal, NOT applied — review it, ` +
      `then brain_write it with base_sha '${currentSha}'.`;
  }
  // Only theirs is budget-shaped; a trimmed merged proposal would be a corrupted write-back.
  if (tokensOf(result) > budget) {
    const overhead = tokensOf({ ...result, theirs: "" });
    const allowed = Math.max(160, (budget - overhead) * 4);
    if (cpLen(theirs) > allowed) {
      result["theirs"] = headToLastSpace(theirs, allowed) + " …";
      result["truncated"] = true;
    }
  }
  return result;
}

export interface WritePayloadOptions {
  baseSha?: string | null;
  budgetTokens?: number | null;
  refusal?: string | null;
}

export type WriteStatus = "ok" | "badpath" | "conflict" | "violation" | "exists";

/** The one guarded write path (spec/70): resolve → atomic write → henxels referee
 * → rollback-or-recompile → live delta, plus base_sha optimistic concurrency.
 * Returns [status, payload]:
 *
 *   "ok"        → {path, seq, sha, warning?}  (sha = new content sha256)
 *   "badpath"   → {instruction}               (traversal / non-kebab / reserved)
 *   "conflict"  → the spec/70 conflict dict (ok/conflict/current_sha/theirs/…)
 *   "violation" → {instruction}               (henxels rejected it; rolled back)
 *   "exists"    → {instruction}               (create mode, target present)
 *
 * Both brain_write (MCP, via writePayload) and PUT /api/docs (REST) call this —
 * one source of truth, mapped onto each surface's shape. On a stale base_sha the
 * conflict carries a `merged` proposal (three-way / LLM) when the ladder resolves
 * one — the same shape the Python engine returns. */
export async function guardedWrite(
  state: ServeState,
  doc: string,
  content: string,
  mode: unknown = "create",
  baseSha: string | null = null,
  budgetTokens: number | null = null,
): Promise<[WriteStatus, Record<string, unknown>]> {
  let writeMode = String(mode ?? "create");
  if (!["create", "replace", "append_section"].includes(writeMode)) {
    writeMode = "create"; // forgiving enums (spec/70)
  }

  const [rel, problem] = resolveWritePath(state, doc);
  if (problem !== null) return ["badpath", { instruction: problem }];
  const target = join(state.root, rel!);
  let previous: Buffer | null = null;
  try {
    if (statSync(target).isFile()) previous = readFileSync(target);
  } catch {
    previous = null;
  }

  let text = content.endsWith("\n") ? content : content + "\n";

  // spec/70 optimistic concurrency + the merge ladder. A mismatched base_sha
  // means the writer's knowledge is stale — the server MUST NOT write; it returns
  // the conflict plus, when the ladder resolves one, a merged PROPOSAL (never
  // auto-applied). An omitted base_sha keeps today's last-write-wins.
  const base = typeof baseSha === "string" ? baseSha.trim().toLowerCase() : "";
  if (base !== "") {
    if (previous === null) {
      // deleted-since-read (spec/70 edge semantics: current_sha and theirs are null)
      return [
        "conflict",
        { ok: false, conflict: true, current_sha: null, theirs: null, instruction: CONFLICT_INSTRUCTION },
      ];
    }
    if (sha256Hex(previous) !== base) {
      return ["conflict", await conflictPayload(state, rel!, previous, text, base, budgetTokens)];
    }
  }

  if (writeMode === "create" && previous !== null) {
    return ["exists", { instruction: `'${rel}' already exists — use mode 'replace' or 'append_section'` }];
  }

  if (writeMode === "append_section" && previous !== null) {
    text = previous.toString("utf8").replace(/\n+$/, "") + "\n\n" + text;
  }
  atomicWrite(target, Buffer.from(text, "utf8"));

  const [violation, warning] = runHenxels(state, rel!);
  if (violation !== null) {
    if (previous === null) {
      try {
        unlinkSync(target);
      } catch {
        /* already gone */
      }
    } else {
      atomicWrite(target, previous);
    }
    return ["violation", { instruction: violation }];
  }

  const now = utcNowSeconds();
  const stamped = bumpTimestamp(readFileSync(target, "utf8"), now);
  const stampedBytes = Buffer.from(stamped, "utf8");
  atomicWrite(target, stampedBytes);

  const result = await recompileAndBroadcast(state);
  const payload: Record<string, unknown> = { path: rel, seq: result.seq, sha: sha256Hex(stampedBytes) };
  if (warning !== null) payload["warning"] = warning;
  return ["ok", payload];
}

async function singleWrite(
  state: ServeState,
  doc: string,
  content: string,
  mode: unknown = "create",
  options: WritePayloadOptions = {},
): Promise<Record<string, unknown>> {
  const { baseSha = null, budgetTokens = null, refusal = null } = options;
  if (refusal) return { ok: false, instruction: refusal };
  const [status, payload] = await guardedWrite(state, doc, content, mode, baseSha, budgetTokens);
  if (status === "ok") {
    const out: Record<string, unknown> = {
      ok: true,
      path: payload["path"],
      seq: payload["seq"],
      hint: `brain_read '${payload["path"]}' to verify — connected UIs already got the delta.`,
    };
    if ("warning" in payload) out["warning"] = payload["warning"];
    return out;
  }
  if (status === "conflict") return payload;
  return { ok: false, instruction: payload["instruction"] };
}

// -- brain_show ----------------------------------------------------------------------

export const NO_SERVER_CAVEAT =
  " No brainpick serve is running for this bundle, so nothing is actually " +
  "visible yet — start one with `brainpick serve --root <bundle>`.";

/** The 'what to do next' line for brain_show (spec/95 small-LLM ergonomics).
 * `serverReachable` is false only for the local-fallback path (no running
 * `brainpick serve` answered) — the one case where "live in every open UI"
 * would otherwise be a flat lie, so it earns an honest caveat. */
export function showHint(
  shown: number,
  dropped: string[],
  cleared: boolean,
  serverReachable = true,
): string {
  let base: string;
  if (cleared) {
    base = "cleared — every open UI dropped its spotlight and caption.";
  } else if (shown === 0 && dropped.length > 0) {
    base =
      "nothing resolved — no name matched a doc or entity; " +
      "check them with brain_search, then brain_show again.";
  } else {
    base =
      `showing ${shown} node(s) live in every open UI — ` +
      "call brain_show again to change it, or with clear:true to dismiss.";
    if (dropped.length > 0) base += ` (dropped ${dropped.length}: ${dropped.join(", ")})`;
  }
  if (!serverReachable) base += NO_SERVER_CAVEAT;
  return base;
}

/** Try to hand this presentation to an already-running `brainpick serve` for the
 * same bundle root, the same way `brainpick show` (the CLI) already does — it
 * broadcasts to a REAL UI, unlike the stdio MCP process's own private,
 * unattached ServeState. Returns the server's result (with our hint attached),
 * an error object if a server answered but rejected the request, or null if no
 * server answered at all — the caller's cue to fall back to the local, UI-less
 * presentation (spec/95 follow-up, mirrors the Python engine). */
async function proxyShow(
  state: ServeState,
  body: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  const baseUrl = `http://${connectableHost(state.config.serve.host)}:${state.config.serve.port}`;
  const token = state.config.serve.token || null;
  const { result, error, unreachable } = await postShow(baseUrl, body, token);
  if (result !== undefined) {
    const shown = (result["shown"] as number) ?? 0;
    const dropped = (result["dropped"] as string[]) ?? [];
    result["hint"] = showHint(shown, dropped, Boolean(body["clear"]));
    return result;
  }
  if (unreachable) return null;
  return {
    ok: false,
    dropped: [],
    error,
    hint: "a brainpick serve is running but rejected the presentation — fix the error above, then try again.",
  };
}

/** brain_show's MCP result (spec/95): proxy to a running `brainpick serve` when
 * one answers (it does the real resolving + broadcasting); otherwise fall back
 * to resolving + broadcasting on this process's own orphaned state, honestly
 * caveated since nothing is actually watching it. Never writes — not behind
 * [serve] writes, only the normal auth. Forgiving: unresolved nodes are
 * dropped, listed. */
async function singleShow(
  state: ServeState,
  nodes?: string[] | null,
  focus?: string | null,
  mode?: string | null,
  annotation?: string | null,
  clear = false,
): Promise<Record<string, unknown>> {
  const body: Record<string, unknown> = {};
  if (nodes != null) body["nodes"] = nodes;
  if (focus != null) body["focus"] = focus;
  if (mode != null) body["mode"] = mode;
  if (annotation != null) body["annotation"] = annotation;
  if (clear) body["clear"] = true;
  const proxied = await proxyShow(state, body);
  if (proxied !== null) return proxied;

  const [presentation, dropped] = state.present(
    nodes ?? null,
    focus ?? null,
    mode ?? null,
    annotation ?? null,
    clear,
  );
  const presentedNodes = presentation["nodes"] as string[];
  const cleared =
    presentedNodes.length === 0 &&
    presentation["focus"] === null &&
    presentation["mode"] === null &&
    presentation["annotation"] === null;
  return {
    ok: true,
    shown: presentedNodes.length,
    dropped,
    seq: presentation["seq"],
    hint: showHint(presentedNodes.length, dropped, cleared, false),
  };
}

// -- federation (spec/75): route, fan out, merge, qualify ------------------------------
//
// Every public payload builder takes a ServeState (one brain — the pre-federation
// shapes, byte-for-byte, synchronously) OR a BrainSet (a promise: brains load
// lazily). A single-brain set behaves as its state, except that qualified
// `alias:path` docs are still accepted; a federated set fans out / routes and
// qualifies every path it returns.

export type Payload = Record<string, unknown>;

function stripAlias(set: BrainSet, doc: string): string {
  const [alias, rel] = splitQualified(doc);
  return alias !== null && set.byAlias(alias) !== null ? rel : doc;
}

/** The brain's stamped [brain] format (spec/85), or null when the bundle is not a
 * brain — a wiki mounted in a set has no format and is never "behind". */
function brainFormat(brain: Brain): number | null {
  let config;
  try {
    config = brain.state !== null ? brain.state.config : loadConfig(brain.root);
  } catch {
    return null; // an unreadable config is reported as unreadable, separately
  }
  const format = config?.brain?.format;
  return typeof format === "number" && format > 0 ? format : null;
}

type Unreadable = { alias: string; root: string; reason: string };

/** [listing, unreadable] — spec/75 plus spec/100. A brain that cannot be read
 * reports docs/tiers/version/format as unknown (never 0, never {}), so a genuinely
 * empty brain and a broken one can never be confused. */
function brainsListing(set: BrainSet): [Payload[], Unreadable[]] {
  const unreadable: Unreadable[] = [];
  const listing = set.brains.map((brain) => {
    const root = relativeRoot(brain.root);
    const reason = set.unreadableReason(brain);
    if (reason !== null) {
      unreadable.push({ alias: brain.alias, root, reason });
      return {
        alias: brain.alias,
        role: brain.role,
        access: brain.access,
        here: brain.here,
        root,
        docs: null,
        tiers: null,
        version: null,
        format: null,
        unreadable: true,
      };
    }
    const manifest = set.manifestOf(brain);
    const generator = (manifest["generator"] ?? {}) as Record<string, unknown>;
    return {
      alias: brain.alias,
      role: brain.role,
      access: brain.access,
      here: brain.here,
      root,
      docs: Object.keys((manifest["files"] ?? {}) as Record<string, unknown>).length, // = counts.docs
      tiers: manifest["tiers"] ?? {},
      version: (generator["version"] as string) || null,
      format: brainFormat(brain),
      unreadable: false,
    };
  });
  return [listing, unreadable];
}

function aliasList(set: BrainSet): string {
  return set.brains.map((b) => b.alias).join(", ");
}

/**
 * spec/70 Freshness: adopt any out-of-process compile before a payload reads held
 * state, so every tool observes the artifacts on disk rather than the snapshot taken
 * when the server started. Returns `target` so callers can wrap in place. In a
 * federated set only the brains already loaded are adopted — an unloaded brain
 * compiles on its first `stateFor`, which is adoption enough.
 */
function fresh<T extends ServeState | BrainSet>(target: T): T {
  if (target instanceof BrainSet) {
    for (const brain of target.brains) brain.state?.adoptExternalCompile();
  } else {
    target.adoptExternalCompile();
  }
  return target;
}

export function overviewPayload(state: ServeState, budgetTokens?: number | null, scope?: string | null): Payload;
export function overviewPayload(set: BrainSet, budgetTokens?: number | null, scope?: string | null): Promise<Payload>;
export function overviewPayload(
  target: ServeState | BrainSet,
  budgetTokens?: number | null,
  scope?: string | null,
): Payload | Promise<Payload> {
  fresh(target);
  if (!(target instanceof BrainSet)) return singleOverview(target, budgetTokens);
  return federatedOverview(target, budgetTokens, scope);
}

async function federatedOverview(set: BrainSet, budgetTokens?: number | null, scope?: string | null): Promise<Payload> {
  if (!set.federated) return singleOverview(await set.stateFor(set.brains[0]!), budgetTokens);
  const [chosen, dropped] = parseScope(set, scope);
  let focus = scope && chosen.length > 0 && chosen.length < set.brains.length ? chosen[0]! : set.focus;
  // The focus itself may be the broken one — fall back to a readable brain so the
  // set still answers (spec/100: degradation is per brain, never per set).
  if (set.unreadableReason(focus) !== null) {
    focus = set.brains.find((b) => set.unreadableReason(b) === null) ?? focus;
  }
  const [focusState, focusReason] = await set.readableStateFor(focus);
  // Load the focus BEFORE listing: stateFor compiles a brain that was never
  // compiled, and the listing reads each brain's manifest (docs, tiers, version).
  const [listing, unreadable] = brainsListing(set);
  if (focusState === null) {
    // every brain in the set is unreadable
    const broken =
      unreadable.length > 0
        ? unreadable
        : [{ alias: focus.alias, root: relativeRoot(focus.root), reason: focusReason ?? "" }];
    return {
      brains: listing,
      unreadable: broken,
      bundle: focus.alias,
      counts: {},
      tiers: {},
      hint: unreadableHint(broken),
    };
  }
  const single = qualifyPaths(focus.alias, singleOverview(focusState, budgetTokens));
  const note = dropped.length > 0 ? `unknown scope '${dropped.join(", ")}' ignored. ` : "";
  let hint =
    note +
    `${set.brains.length} brains (${aliasList(set)}) — tree shows '${focus.alias}'; ` +
    "brain_search searches all of them (scope narrows: here, me, or aliases); paths are alias:path.";
  if (single["truncated"]) hint += " Tree trimmed to fit budget_tokens.";
  const readOnly = set.brains.filter((b) => b.access === READ_ONLY).map((b) => b.alias);
  if (readOnly.length > 0) {
    // spec/105: say where complements go before the agent tries to write
    const own = set.cortex ? set.cortex.alias : "your own brain";
    hint +=
      ` ${readOnly.join(", ")} ${readOnly.length === 1 ? "is" : "are"} ` +
      `read-only (a mirror of upstream) — complement in ${own}, propose ` +
      "fixes with brain_contribute.";
  }
  const ghosts = (single["top_ghosts"] as Array<Record<string, unknown>>).map((g) => ({
    ...g,
    target: qualify(focus.alias, String(g["target"])),
  }));
  // spec/100: skew leads the hint, and unreadable leads skew — a brain that cannot
  // be read is a worse condition than one that is merely behind.
  const skew = skewOf(listing as Record<string, unknown>[]);
  if (skew !== null) hint = `${String(skew["hint"])} ${hint}`;
  if (unreadable.length > 0) hint = `${unreadableHint(unreadable)} ${hint}`;
  return {
    brains: listing,
    ...single,
    bundle: focus.alias,
    top_ghosts: ghosts,
    ...(skew !== null ? { skew } : {}),
    ...(unreadable.length > 0 ? { unreadable } : {}),
    hint,
  };
}

export function searchPayload(
  state: ServeState,
  query: string,
  mode?: unknown,
  limit?: unknown,
  budgetTokens?: number | null,
  scope?: string | null,
  now?: Date | null,
): Promise<Payload>;
export function searchPayload(
  set: BrainSet,
  query: string,
  mode?: unknown,
  limit?: unknown,
  budgetTokens?: number | null,
  scope?: string | null,
  now?: Date | null,
): Promise<Payload>;
export async function searchPayload(
  target: ServeState | BrainSet,
  query: string,
  mode: unknown = "auto",
  limit: unknown = 8,
  budgetTokens?: number | null,
  scope?: string | null,
  now?: Date | null,
): Promise<Payload> {
  fresh(target);
  if (!(target instanceof BrainSet)) return singleSearch(target, query, mode, limit, budgetTokens, now);
  if (!target.federated) {
    return singleSearch(await target.stateFor(target.brains[0]!), query, mode, limit, budgetTokens, now);
  }

  const budget = budgetTokens || 1200;
  let bounded: number;
  if (typeof limit === "number" && Number.isFinite(limit)) bounded = Math.max(1, Math.min(Math.trunc(limit), 50));
  else if (typeof limit === "string" && /^[+-]?\d+$/.test(limit.trim())) {
    bounded = Math.max(1, Math.min(parseInt(limit.trim(), 10), 50));
  } else bounded = 8;
  const [chosen, dropped] = parseScope(target, scope);

  // key = (rank, set order, path) — never score: scores are not comparable across brains (spec/75)
  const merged: Array<{ key: [number, number, string]; hit: Payload }> = [];
  const used: string[] = [];
  let degraded: unknown = null;
  let modeNote = "";
  const contributing: string[] = [];
  const unreadable: Unreadable[] = [];
  for (let order = 0; order < chosen.length; order++) {
    const brain = chosen[order]!;
    // spec/100: a brain that cannot be read is reported, not thrown — the rest of
    // the set still answers.
    const [brainState, reason] = await target.readableStateFor(brain);
    if (brainState === null) {
      unreadable.push({ alias: brain.alias, root: relativeRoot(brain.root), reason: reason ?? "" });
      continue;
    }
    const body = await singleSearch(brainState, query, mode, bounded, 1e9, now);
    const hint = String(body["hint"]);
    if (hint.startsWith("unknown mode")) modeNote = hint.split(". ", 1)[0] + ". ";
    for (const m of body["used_modes"] as string[]) if (!used.includes(m)) used.push(m);
    degraded = degraded ?? body["degraded_from"];
    const hits = body["hits"] as Array<Record<string, unknown>>;
    if (hits.length > 0) contributing.push(brain.alias);
    hits.forEach((hit, rank) => {
      merged.push({
        key: [rank, order, String(hit["path"])],
        hit: {
          path: qualify(brain.alias, String(hit["path"])),
          brain: brain.alias,
          title: hit["title"],
          description: hit["description"],
          score: hit["score"],
          why: hit["why"],
        },
      });
    });
  }
  merged.sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || cmpStr(a.key[2], b.key[2]));
  const all = merged.map((m) => m.hit).slice(0, bounded);
  const hits = [...all];
  const result: Payload = {
    hits,
    searched: chosen.map((b) => b.alias),
    contributing,
    used_modes: ["keyword", "semantic", "graph", "title"].filter((m) => used.includes(m)),
    degraded_from: degraded ?? null,
    truncated: false,
    hint: "",
  };
  while (tokensOf(result) > budget && hits.length > 1) {
    hits.pop();
    result["truncated"] = true;
  }
  let notes = modeNote + (dropped.length > 0 ? `unknown scope '${dropped.join(", ")}' ignored. ` : "");
  let hint: string;
  if (result["truncated"]) hint = `${all.length - hits.length} hits trimmed — raise budget_tokens or sharpen the query.`;
  else if (hits.length > 0) hint = `brain_read '${hits[0]!["path"]}' opens the best hit (paths are alias:path).`;
  else hint = `no hits in ${chosen.map((b) => b.alias).join(", ")} — brain_overview lists every brain.`;
  if (unreadable.length > 0) {
    // spec/100: loud on every call that touches the set
    result["unreadable"] = unreadable;
    notes = `${unreadableHint(unreadable)} ${notes}`;
  }
  result["hint"] = notes + hint;
  return result;
}

/** [brain, rel path] or an error payload for read/neighbors. */
async function route(set: BrainSet, doc: string, verb: string): Promise<[Brain, string] | Payload> {
  const resolution = await set.resolve(doc);
  if (resolution.outcome === "ok") return [resolution.brain, resolution.payload.path];
  if (resolution.outcome === "unknown_brain") {
    const [alias] = splitQualified(doc);
    return {
      error: `no brain called '${alias}' — brains here: ${resolution.payload.join(", ")}`,
      hint: "brain_overview lists every brain and its alias.",
    };
  }
  if (resolution.outcome === "ambiguous") {
    return {
      disambiguation: resolution.payload,
      hint: `several docs match across brains — call ${verb} again with one alias:path.`,
    };
  }
  return {
    error: `nothing in any brain matches '${doc}'`,
    suggestions: resolution.payload,
    hint: "try brain_search (it searches every brain), or brain_overview for the brain list.",
  };
}

export function readPayload(
  state: ServeState,
  doc: string,
  sections?: readonly string[] | null,
  budgetTokens?: number | null,
): Payload;
export function readPayload(
  set: BrainSet,
  doc: string,
  sections?: readonly string[] | null,
  budgetTokens?: number | null,
): Promise<Payload>;
export function readPayload(
  target: ServeState | BrainSet,
  doc: string,
  sections?: readonly string[] | null,
  budgetTokens?: number | null,
): Payload | Promise<Payload> {
  fresh(target);
  if (!(target instanceof BrainSet)) return singleRead(target, doc, sections, budgetTokens);
  return federatedRead(target, doc, sections, budgetTokens);
}

async function federatedRead(
  set: BrainSet,
  doc: string,
  sections?: readonly string[] | null,
  budgetTokens?: number | null,
): Promise<Payload> {
  if (!set.federated) return singleRead(await set.stateFor(set.brains[0]!), stripAlias(set, doc), sections, budgetTokens);
  const routed = await route(set, doc, "brain_read");
  if (!Array.isArray(routed)) return routed;
  const [brain, rel] = routed;
  const result = qualifyPaths(brain.alias, singleRead(await set.stateFor(brain), rel, sections, budgetTokens));
  result["brain"] = brain.alias;
  if (!result["truncated"]) result["hint"] = `brain_neighbors '${result["path"]}' walks the links around this doc.`;
  // spec/105: cross-brain backlinks — your cortex notes that point at an implant page
  const anns = await annotations(set, brain, String(result["path"] ?? qualify(brain.alias, rel)));
  if (anns.length > 0) {
    result["annotations"] = anns;
    result["hint"] += ` ${anns.length} other brain page(s) point at this one (annotations) — your own notes or corrections; read them before trusting this page alone.`;
  }
  return result;
}

export function neighborsPayload(
  state: ServeState,
  doc: string,
  depth?: unknown,
  layer?: unknown,
  budgetTokens?: number | null,
): Payload;
export function neighborsPayload(
  set: BrainSet,
  doc: string,
  depth?: unknown,
  layer?: unknown,
  budgetTokens?: number | null,
): Promise<Payload>;
export function neighborsPayload(
  target: ServeState | BrainSet,
  doc: string,
  depth: unknown = 1,
  layer: unknown = "links",
  budgetTokens?: number | null,
): Payload | Promise<Payload> {
  fresh(target);
  if (!(target instanceof BrainSet)) return singleNeighbors(target, doc, depth, layer, budgetTokens);
  return federatedNeighbors(target, doc, depth, layer, budgetTokens);
}

async function federatedNeighbors(
  set: BrainSet,
  doc: string,
  depth: unknown,
  layer: unknown,
  budgetTokens?: number | null,
): Promise<Payload> {
  if (!set.federated) {
    return singleNeighbors(await set.stateFor(set.brains[0]!), stripAlias(set, doc), depth, layer, budgetTokens);
  }
  const routed = await route(set, doc, "brain_neighbors");
  if (!Array.isArray(routed)) return routed;
  const [brain, rel] = routed;
  const result = qualifyPaths(brain.alias, singleNeighbors(await set.stateFor(brain), rel, depth, layer, budgetTokens));
  result["brain"] = brain.alias;
  result["hint"] = String(result["hint"]).replace(`'${rel}'`, `'${qualify(brain.alias, rel)}'`);
  return result;
}

export async function writePayload(
  target: ServeState | BrainSet,
  doc: string,
  content: string,
  mode: unknown = "create",
  options: WritePayloadOptions = {},
): Promise<Payload> {
  // a write resolves its base and conflict check against current records too
  fresh(target);
  if (!(target instanceof BrainSet)) return singleWrite(target, doc, content, mode, options);
  if (!target.federated) {
    return singleWrite(await target.stateFor(target.brains[0]!), stripAlias(target, doc), content, mode, options);
  }
  const [alias, rel] = splitQualified(doc);
  let brain: Brain | null;
  if (alias === null) {
    // here, else the cortex — a write falls back to the agent's own memory and
    // never guesses between implants (spec/75)
    brain = target.here ?? target.cortex;
    if (brain === null) {
      return {
        ok: false,
        instruction: `qualify the target — brain_write writes to one brain: use alias:path with one of ${aliasList(target)}`,
      };
    }
  } else {
    brain = target.byAlias(alias);
    if (brain === null) return { ok: false, instruction: `no brain called '${alias}' — brains here: ${aliasList(target)}` };
  }
  // spec/105: a refusal that only says "no" strands the knowledge the agent was
  // about to record — name both routes, the cross-brain link pre-computed.
  if (brain.access === READ_ONLY) {
    const mdRel = rel.endsWith(".md") ? rel : `${rel}.md`;
    const own = target.cortex ? target.cortex.alias : null;
    const link = brainLinkFor(brain, mdRel);
    const ground = link ? ` and ground it with ${link}` : "";
    const where = own ? `brain_write '${own}:<path>'` : "brain_write into your own brain";
    return {
      ok: false,
      brain: brain.alias,
      access: READ_ONLY,
      brain_link: link,
      instruction:
        `${brain.alias} is read-only (a mirror of its upstream — never written here). ` +
        `Two routes: (1) COMPLEMENT — write what you concluded into your own memory: ` +
        `${where}${ground}; (2) CORRECT the implant itself — brain_contribute with the ` +
        "same arguments proposes the change upstream as a pull request.",
    };
  }
  const result = await singleWrite(await target.stateFor(brain), rel, content, mode, options);
  if (result["ok"]) {
    result["path"] = qualify(brain.alias, String(result["path"]));
    result["brain"] = brain.alias;
    result["hint"] = `brain_read '${result["path"]}' to verify — connected UIs already got the delta.`;
  }
  return result;
}

function requirement(
  id: string,
  required: boolean,
  satisfied: boolean,
  what: string,
  why: string,
  detail?: string | null,
  fix?: string | null,
): Record<string, unknown> {
  const out: Record<string, unknown> = { id, required, satisfied, what, why };
  if (!satisfied) {
    if (detail) out["detail"] = detail;
    if (fix) out["fix"] = fix;
  }
  return out;
}

/** spec/100 brain_contract: the requirements a bundle must satisfy, as data.
 *
 * Reporting that a brain is unreadable says what is wrong, never what right looks
 * like. An implant is deliberately free to choose its own folder layout, naming
 * and memory types — so the small, stable floor brainpick actually needs has to be
 * announceable, or every fix starts by reading brainpick's source. This is
 * `brainpick doctor` for agents rather than humans. */
export async function contractPayload(
  target: ServeState | BrainSet,
  compileFirst = true,
): Promise<Payload> {
  // NOT via fresh(): adopting a compile reads the manifest, and a corrupt manifest
  // is precisely a condition this tool exists to diagnose. It must survive every
  // bundle state, including the broken ones.
  let state: ServeState | BrainSet = target;
  try {
    state = fresh(target);
  } catch {
    state = target;
  }
  let root: string;
  let alias: string;
  let held: ServeState;
  if (state instanceof BrainSet) {
    const brain = state.focus;
    const [readable, reason] = await state.readableStateFor(brain);
    root = brain.root;
    alias = brain.alias;
    if (readable === null) {
      return {
        brain: alias,
        satisfied: false,
        requirements: [
          requirement(
            "bundle-root",
            true,
            false,
            "a directory holding brainpick.toml, or passed as --root",
            "the engine reads config only in exactly that directory — no upward walk",
            reason,
            `brainpick compile --root ${root}`,
          ),
        ],
        hint: `${alias} could not be read: ${reason}.`,
      };
    }
    held = readable;
  } else {
    held = state;
    root = state.root;
    alias = basename(state.root);
  }

  if (compileFirst) {
    try {
      await runCompile(root, false, null, held.config, held.configRoot);
      await held.load();
    } catch {
      // a failed compile shows up as an unmet requirement below
    }
  }

  const reqs: Record<string, unknown>[] = [];
  const rootOk = existsSync(root) && statSync(root).isDirectory();
  reqs.push(
    requirement(
      "bundle-root",
      true,
      rootOk,
      "a directory holding brainpick.toml, or passed as --root",
      "the engine reads config only in exactly that directory — no upward walk",
      rootOk ? null : "the bundle root does not exist",
      `brainpick compile --root ${root}`,
    ),
  );

  const manifestPath = join(root, ".brainpick", "manifest.json");
  let manifest: Record<string, unknown> | null = null;
  let manifestDetail: string | null = null;
  if (!existsSync(manifestPath)) {
    manifestDetail = "no .brainpick/manifest.json — this bundle was never compiled";
  } else {
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
    } catch (error) {
      manifestDetail =
        error instanceof SyntaxError
          ? "manifest.json is not valid JSON"
          : `manifest.json could not be read (${String(error)})`;
    }
  }
  reqs.push(
    requirement(
      "manifest",
      true,
      manifest !== null,
      ".brainpick/manifest.json, valid JSON, written by `brainpick compile`",
      "the manifest is the handoff between the compiler and every reader",
      manifestDetail,
      `brainpick compile --root ${root}`,
    ),
  );

  const missing: string[] = [];
  if (manifest !== null) {
    for (const rel of ["t1/graph.json", "t1/docs.jsonl"]) {
      if (!existsSync(join(root, ".brainpick", ...rel.split("/")))) missing.push(rel);
    }
  }
  reqs.push(
    requirement(
      "artifacts",
      true,
      manifest !== null && missing.length === 0,
      "the t1/ artifacts the manifest names, readable",
      "every read — search, overview, neighbors — is served from them, not from the markdown",
      missing.length > 0
        ? `missing: ${missing.join(", ")}`
        : manifest !== null
          ? null
          : "no manifest, so no artifacts to check",
      `brainpick compile --root ${root}`,
    ),
  );

  let freshOk = false;
  let freshDetail: string | null = null;
  try {
    const verdict = checkFresh(root, held.config, held.configRoot);
    freshOk = verdict.fresh;
    freshDetail = verdict.fresh ? null : verdict.reason;
  } catch (error) {
    freshDetail = String(error);
  }
  reqs.push(
    requirement(
      "fresh",
      false,
      freshOk,
      "artifacts newer than the sources they were compiled from",
      "a stale read is indistinguishable from a correct one at the call site",
      freshDetail,
      `brainpick compile --root ${root}`,
    ),
  );

  const records = held.records ?? [];
  const total = records.length;
  const typed = records.filter((r) => String((r as unknown as Record<string, unknown>)["type"] ?? "").trim()).length;
  reqs.push(
    requirement(
      "frontmatter",
      false,
      total === 0 || typed === total,
      "docs carry OKF frontmatter; `type` is the one MUST",
      "a doc without it still compiles, but ranks and groups as an unknown — " +
        "layout is yours, this is what it costs",
      total === 0 || typed === total ? null : `${total - typed} of ${total} docs have no \`type\``,
      "add `type:` to the frontmatter of the docs listed by `brainpick doctor`",
    ),
  );

  const format = held.config?.brain?.format ?? 0;
  reqs.push(
    requirement(
      "brain-format",
      false,
      Boolean(format),
      "[brain] format — absent means a wiki, which is legitimate",
      "the format decides where knowledge goes: journal paths, and whether conventions exist at all",
      format ? null : "no [brain] section — this bundle is a wiki, not a brain",
      "add [brain] format = 3 to brainpick.toml (brainpick migrate --to 3)",
    ),
  );

  const requiredCount = reqs.filter((r) => r["required"] === true).length;
  const unmet = reqs.filter((r) => r["required"] === true && r["satisfied"] === false);
  const advisory = reqs.filter((r) => r["required"] === false && r["satisfied"] === false);
  let hint: string;
  if (unmet.length > 0) {
    hint =
      `${unmet.length} of ${requiredCount} required requirements unmet: ` +
      `${unmet.map((r) => r["id"]).join(", ")} — ${String(unmet[0]!["fix"] ?? "see `what` and `why`")}.`;
  } else if (advisory.length > 0) {
    hint =
      `every required requirement is met; ${advisory.length} optional one(s) open ` +
      `(${advisory.map((r) => r["id"]).join(", ")}) — layout is yours, these are the only ` +
      `things brainpick needs.`;
  } else {
    hint = "every requirement is met.";
  }
  return { brain: alias, satisfied: unmet.length === 0, requirements: reqs, hint };
}

export function showPayload(
  target: ServeState | BrainSet,
  nodes?: string[] | null,
  focus?: string | null,
  mode?: string | null,
  annotation?: string | null,
  clear = false,
): Promise<Payload> {
  fresh(target);
  if (!(target instanceof BrainSet)) return singleShow(target, nodes, focus, mode, annotation, clear);
  return federatedShow(target, nodes, focus, mode, annotation, clear);
}

async function federatedShow(
  set: BrainSet,
  nodes?: string[] | null,
  focus?: string | null,
  mode?: string | null,
  annotation?: string | null,
  clear = false,
): Promise<Payload> {
  if (!set.federated) {
    const only = await set.stateFor(set.brains[0]!);
    const stripped = nodes ? nodes.map((n) => stripAlias(set, n)) : nodes;
    return await singleShow(only, stripped, focus ? stripAlias(set, focus) : focus, mode, annotation, clear);
  }
  // A presentation is one UI: the brain of the first resolved node (else here, else
  // the first brain) hosts it; nodes from other brains are dropped and listed.
  let brain: Brain | null = null;
  for (const token of [...(nodes ?? []), ...(focus ? [focus] : [])]) {
    const resolution = await set.resolve(token);
    if (resolution.outcome === "ok") {
      brain = resolution.brain;
      break;
    }
  }
  brain = brain ?? set.focus;
  const kept: string[] = [];
  const foreign: string[] = [];
  for (const token of nodes ?? []) {
    const [alias, rel] = splitQualified(token);
    if (alias === null || alias === brain.alias) kept.push(rel);
    else foreign.push(token);
  }
  const focusRel = focus ? splitQualified(focus)[1] : focus;
  const result = await singleShow(await set.stateFor(brain), nodes != null ? kept : nodes, focusRel, mode, annotation, clear);
  result["dropped"] = [...foreign, ...(result["dropped"] as string[])];
  result["brain"] = brain.alias;
  if (foreign.length > 0) {
    result["hint"] = `${result["hint"]} (a presentation shows one brain — '${brain.alias}'; other brains' nodes dropped)`;
  }
  return result;
}

function brainConfigPair(brain: Brain): [string, ReturnType<typeof loadConfig>] {
  if (brain.configRoot !== null) return [brain.configRoot, loadConfig(brain.configRoot)];
  if (brain.state !== null) {
    const cfg = brain.state.config;
    return [inferConfigRoot(brain.root, cfg), cfg];
  }
  const cfg = loadConfig(brain.root);
  return [inferConfigRoot(brain.root, cfg), cfg];
}

export function instructionsFor(target: ServeState | BrainSet): string {
  const base =
    "A compiled knowledge bundle (an agent's brain). Start with brain_overview, " +
    "find docs with brain_search, open them with brain_read, walk links with " +
    "brain_neighbors, and add knowledge with brain_write.";
  if (!(target instanceof BrainSet) || !target.federated) {
    let extra: string | null = null;
    if (target instanceof BrainSet) {
      const [cfgRoot, cfg] = brainConfigPair(target.brains[0]!);
      extra = renderAgentPrompt(cfgRoot, cfg);
    } else {
      const cfgRoot = target.configRoot ?? inferConfigRoot(target.root, target.config);
      extra = renderAgentPrompt(cfgRoot, target.config);
    }
    return extra ? `${base}\n\n${extra}` : base;
  }
  const aliases = target.brains
    .map((b) => b.alias + (b.here ? " (here)" : isCortex(b.role) ? " (me)" : ""))
    .join(", ");
  const text =
    `${target.brains.length} brains behind one server: ${aliases}. brain_search searches ` +
    "all of them by default (scope narrows to here, me, or aliases); every path is " +
    "alias:path and brain_read/brain_neighbors/brain_write take it. " +
    base;
  const entries = target.brains.map((b) => {
    const [cfgRoot, cfg] = brainConfigPair(b);
    return { configRoot: cfgRoot, config: cfg, isCortex: isCortex(b.role), isHere: b.here };
  });
  const extra = renderFederatedAgentPrompt(entries);
  return extra ? `${text}\n\n${extra}` : text;
}

// -- the McpServer wrapper -------------------------------------------------------------

function textResult(payload: Record<string, unknown>) {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload) }] };
}

/** One McpServer over a shared ServeState. Stdio holds a single instance;
 * the streamable-HTTP mount calls this factory per request (stateless). */
export function createMcpServer(state: ServeState | BrainSet, writeRefusal: string | null = null): McpServer {
  const server = new McpServer({ name: "brainpick", version: VERSION }, { instructions: instructionsFor(state) });

  const budgetTokens = z.number().int().optional();
  const scope = z.string().optional();
  // a single-brain server keeps its synchronous, pre-federation payloads; a
  // BrainSet answers through the routing layer above (spec/75)
  const target = state as ServeState & BrainSet;

  server.registerTool(
    "brain_overview",
    {
      description:
        "One screen of the whole brain: doc/edge counts, tier status, and every doc " +
        "grouped by folder with its one-line description. Call this first to orient. " +
        "With several brains behind this server, `brains` lists them and scope " +
        "(all|here|me|alias,alias) picks which one the tree shows.",
      inputSchema: { scope, budget_tokens: budgetTokens },
    },
    async ({ scope: s, budget_tokens }) => textResult(await overviewPayload(target, budget_tokens ?? null, s ?? null)),
  );

  server.registerTool(
    "brain_search",
    {
      description:
        "Find docs by keyword. Returns paths, titles, and descriptions — never full " +
        "bodies. Follow up with brain_read on the best hit's path. With several brains " +
        "behind this server every brain is searched and hits are merged (paths become " +
        "alias:path); scope = all (default) | here | me | a comma-separated alias list.",
      inputSchema: {
        query: z.string(),
        mode: z.string().optional(),
        limit: z.number().int().optional(),
        scope,
        budget_tokens: budgetTokens,
      },
    },
    async ({ query, mode, limit, scope: s, budget_tokens }) =>
      textResult(await searchPayload(target, query, mode ?? "auto", limit ?? 8, budget_tokens ?? null, s ?? null)),
  );

  server.registerTool(
    "brain_read",
    {
      description:
        "Read one doc: frontmatter, outline, content, and linked neighbors. doc can be " +
        "a path (kuu.md), a bare stem (kuu), or an approximate title. Pass sections=[...] " +
        "with names from the outline to read only those parts.",
      inputSchema: {
        doc: z.string(),
        sections: z.array(z.string()).optional(),
        budget_tokens: budgetTokens,
      },
    },
    async ({ doc, sections, budget_tokens }) =>
      textResult(await readPayload(target, doc, sections ?? null, budget_tokens ?? null)),
  );

  server.registerTool(
    "brain_neighbors",
    {
      description:
        "Walk the link graph around one doc, up to depth 3. Returns nearby docs with " +
        "their distance and the connecting edges.",
      inputSchema: {
        doc: z.string(),
        depth: z.number().int().optional(),
        layer: z.string().optional(),
        budget_tokens: budgetTokens,
      },
    },
    async ({ doc, depth, layer, budget_tokens }) =>
      textResult(await neighborsPayload(target, doc, depth ?? 1, layer ?? "links", budget_tokens ?? null)),
  );

  server.registerTool(
    "brain_write",
    {
      description:
        "Write a markdown doc into the bundle, guarded by its henxels contract. mode is " +
        "create (default, never overwrites), replace, or append_section. Pass base_sha " +
        "(the sha256 of the content you last read) to catch concurrent edits: on a " +
        "mismatch nothing is written and the result returns the current content, its " +
        "current_sha to retry with, and — when resolvable — a merged proposal. On a " +
        "contract violation nothing changes and instruction says exactly what to fix.",
      inputSchema: {
        doc: z.string(),
        content: z.string(),
        mode: z.string().optional(),
        base_sha: z.string().optional(),
        budget_tokens: budgetTokens,
      },
    },
    async ({ doc, content, mode, base_sha, budget_tokens }) =>
      textResult(
        await writePayload(target, doc, content, mode ?? "create", {
          baseSha: base_sha ?? null,
          budgetTokens: budget_tokens ?? null,
          refusal: writeRefusal,
        }),
      ),
  );

  server.registerTool(
    "brain_show",
    {
      description:
        "Spotlight a subgraph live in every open UI: highlight nodes, fly the camera " +
        "to focus, switch mode (cosmos|brain), and show a caption — how an agent turns " +
        "'let me explain' into 'let me show you'. Every arg is optional. nodes accept " +
        "doc paths (like brain_read) and entity names; unknown ones are dropped and " +
        "listed. focus defaults to the first node. An empty call, or clear=true, " +
        "dismisses the presentation. This is ephemeral and advisory — it never writes " +
        "the brain.",
      inputSchema: {
        nodes: z.array(z.string()).optional(),
        focus: z.string().optional(),
        mode: z.string().optional(),
        annotation: z.string().optional(),
        clear: z.boolean().optional(),
      },
    },
    async ({ nodes, focus, mode, annotation, clear }) =>
      textResult(
        await showPayload(target, nodes ?? null, focus ?? null, mode ?? null, annotation ?? null, clear ?? false),
      ),
  );

  /** The one brain a sync verb acts on — never a set: each brain is a separate
   * repository with a separate remote and a separate right to refuse (spec/100). */
  const brainState = async (alias?: string | null): Promise<ServeState> => {
    if (!(state instanceof BrainSet)) return state;
    const chosen = (alias ? state.byAlias(alias) : null) ?? state.focus;
    return state.stateFor(chosen);
  };

  server.registerTool(
    "brain_contract",
    {
      description:
        "What this bundle must satisfy for brainpick to work, as data: every " +
        "requirement with its id, whether it is met, what it means and why it matters " +
        "— plus a fix for each unmet one. Folder layout, file naming and memory types " +
        "are yours to choose; this is the small floor underneath them. Call it when a " +
        "brain reports unreadable, or before wiring a new implant.",
      inputSchema: { brain: z.string().optional() },
    },
    async ({ brain }) => textResult(await contractPayload(await brainState(brain ?? null))),
  );

  // spec/100: the sync verbs are exposed by the [serve] git ladder
  // (off | status | sync | push), default off — an upgrade adds no git capability.
  // A tool outside the level is ABSENT from tools/list, never a runtime refusal.
  // createMcpServer is synchronous, so read the level from config rather than from a
  // loaded state: an unloaded brain would otherwise have to be compiled just to learn
  // which tools to register.
  const focusConfig =
    state instanceof BrainSet
      ? (state.focus.state?.config ?? loadConfig(state.focus.configRoot ?? state.focus.root))
      : state.config;
  // spec/100 + spec/105: the ladder off|status|sync|contribute|push, climbed upwards
  const levels: Record<string, number> = { off: 0, status: 1, sync: 2, contribute: 3, push: 4 };
  const allowed = levels[focusConfig.serve.git] ?? 0;

  /** The access of the brain a sync verb acts on — read-write unless the mount says otherwise. */
  async function brainAccess(alias: string | null): Promise<string> {
    if (!(state instanceof BrainSet)) return "read-write";
    const brain = alias ? state.byAlias(alias) : state.focus;
    return brain?.access ?? "read-write";
  }

  if (allowed >= 1) {
    server.registerTool(
      "brain_status",
      {
        description:
          "Where this brain's checkout stands against its remote: ahead, behind, " +
          "dirty, conflicted. Read-only — fetches, never merges or commits. Run it " +
          "before answering from a brain another machine may have moved on.",
        inputSchema: { brain: z.string().optional() },
      },
      async ({ brain }) => textResult(gitStatus((await brainState(brain ?? null)).root)),
    );
  }

  if (allowed >= 2) {
    server.registerTool(
      "brain_sync",
      {
        description:
          "Pull the remote's work into this brain and resolve what collides, " +
          "doc-wise rather than line-wise, so no conflict markers ever reach a doc. " +
          "Commits NOTHING: merged docs are proposals to review, and unresolved ones " +
          "come back with both versions for you to reconcile with brain_write. " +
          "On a read-only brain this is a pure fast-forward mirror.",
        inputSchema: { brain: z.string().optional(), budget_tokens: z.number().optional() },
      },
      async ({ brain, budget_tokens }) =>
        textResult(await syncBrain(await brainState(brain ?? null), budget_tokens ?? null, await brainAccess(brain ?? null))),
    );
  }

  if (allowed >= 3) {
    server.registerTool(
      "brain_contribute",
      {
        description:
          "Propose a change to a brain you cannot push to (a read-only implant): " +
          "the same arguments as brain_write plus a commit message. The change is " +
          "written and committed in a separate working copy (a git worktree on " +
          "branch contrib/<proposal>) — never in the mounted brain — after passing " +
          "that brain's own contract. Several calls stack on one proposal; read the " +
          "read_first pages it returns; then brain_submit. drop=true removes a proposal.",
        inputSchema: {
          doc: z.string().optional(),
          content: z.string().optional(),
          message: z.string().default(""),
          brain: z.string().optional(),
          mode: z.string().optional(),
          base_sha: z.string().optional(),
          proposal: z.string().optional(),
          drop: z.boolean().optional(),
          budget_tokens: z.number().optional(),
        },
      },
      async ({ doc, content, message, brain, mode, base_sha, proposal, drop, budget_tokens }) =>
        textResult(await contributePayload(state, brain ?? null, doc ?? null, content ?? null, mode ?? "create", base_sha ?? null, message, proposal ?? null, drop ?? false, budget_tokens ?? null)),
    );

    server.registerTool(
      "brain_submit",
      {
        description:
          "Send a proposal upstream as a pull request (asking the owners to take " +
          "it). Pushes only to YOUR copy of the repository (the fork), never to the " +
          "original: with gh/tea it opens the pull request and returns pr_url; with " +
          "a `fork` remote it returns a compare_url to click; otherwise a patch file. " +
          "title and body are drafted from your commits and the checks that ran.",
        inputSchema: {
          proposal: z.string(),
          brain: z.string().optional(),
          title: z.string().optional(),
          body: z.string().optional(),
        },
      },
      async ({ proposal, brain, title, body }) =>
        textResult(await submitPayload(state, brain ?? null, proposal, title ?? null, body ?? null)),
    );
  }

  if (allowed >= 4) {
    server.registerTool(
      "brain_push",
      {
        description:
          "Publish this brain: compile, run its henxels contract, stage the bundle, " +
          "commit with your message, push. Refuses when behind (run brain_sync first), " +
          "when conflicts remain, or when the contract cannot be run — an unverified " +
          "push is not a push. Hooks always run. A read-only brain refuses and points " +
          "at brain_contribute.",
        inputSchema: { message: z.string(), brain: z.string().optional() },
      },
      async ({ message, brain }) => textResult(await pushBrain(await brainState(brain ?? null), message, await brainAccess(brain ?? null))),
    );
  }

  server.registerResource(
    "brain-index",
    "brain://index",
    { description: "The generated index block — the bundle's table of contents." },
    async (uri) => {
      const focusState = state instanceof BrainSet ? await state.stateFor(state.focus) : state;
      const path = join(focusState.root, "index.md");
      let text: string;
      try {
        text = readFileSync(path, "utf8");
      } catch {
        return { contents: [{ uri: uri.href, text: "" }] };
      }
      const begin = text.indexOf(BEGIN_PREFIX);
      if (begin !== -1) {
        const end = text.indexOf(END_MARKER, begin);
        if (end !== -1) text = text.slice(begin, end + END_MARKER.length);
      }
      return { contents: [{ uri: uri.href, text }] };
    },
  );

  server.registerResource(
    "brain-doc",
    // single-segment {path} — parity with the Python engine's parked
    // {+path} limitation (nested docs read via the brain_read tool)
    new ResourceTemplate("brain://doc/{path}", { list: undefined }),
    { description: "Raw document content by bundle-relative path (alias:path across brains)." },
    async (uri, variables) => {
      let path = String(variables["path"] ?? "");
      let held: ServeState;
      if (state instanceof BrainSet) {
        const [alias, rel] = splitQualified(path);
        const brain = alias !== null ? state.byAlias(alias) : state.focus;
        if (brain === null) throw new Error(`no brain called '${alias}'`);
        held = await state.stateFor(brain);
        path = rel;
      } else held = state;
      const record = held.recordFor(path);
      if (record === null) throw new Error(`no doc at '${path}'`);
      const filePath = join(held.root, path);
      let text: string;
      try {
        text = readFileSync(filePath, "utf8");
      } catch {
        text = record.text;
      }
      return { contents: [{ uri: uri.href, text }] };
    },
  );

  return server;
}
