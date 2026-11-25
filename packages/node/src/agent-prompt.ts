/** Config-level agent persona and always-on instructions (`[agent]`).
 *
 * These files are pure configuration — never compiled, indexed, or vectorized —
 * and are injected into agent sessions via MCP `instructions` and each harness
 * adapter's native rules/include mechanism. Absent files are silently skipped.
 *
 * Security boundary (spec/80): paths declared in shared, committed `brainpick.toml`
 * are strictly confined inside `configRoot` (no `~`, absolute paths, `..` traversal,
 * or symlinks escaping `configRoot`). External paths are only permitted when set in
 * machine-local `brainpick.local.toml` or `BRAINPICK_AGENT_*` environment variables.
 */
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import { parse as parseToml } from "smol-toml";

import { LOCAL_CONFIG_FILE, loadConfig, type Config } from "./config";
import { posixNormpath } from "./core/bundle";

export interface AgentPromptFile {
  role: "persona" | "instructions";
  configured: string;
  path: string;
  content: string;
}

type Env = Record<string, string | undefined>;

function expandTilde(raw: string, env: Env): string {
  const home = env["HOME"] || homedir();
  if (raw === "~") return home;
  if (raw.startsWith("~/") || raw.startsWith("~\\")) return join(home, raw.slice(2));
  return raw;
}

function realOrResolve(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

function isWithin(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function isTrustedSource(configRoot: string, role: "persona" | "instructions", env: Env): boolean {
  if (env[`BRAINPICK_AGENT_${role.toUpperCase()}`] !== undefined) return true;
  const localPath = join(configRoot, LOCAL_CONFIG_FILE);
  try {
    if (!statSync(localPath).isFile()) return false;
    const data = parseToml(readFileSync(localPath, "utf8")) as Record<string, unknown>;
    const agent = data["agent"];
    return typeof agent === "object" && agent !== null && !Array.isArray(agent) && role in (agent as Record<string, unknown>);
  } catch {
    return false;
  }
}

function resolvePromptPath(
  configRoot: string,
  raw: string,
  role: "persona" | "instructions",
  env: Env,
  warnOnEscape = true,
): string | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  const trusted = isTrustedSource(configRoot, role, env);
  const rootReal = realOrResolve(configRoot);

  if (!trusted) {
    if (cleaned === "~" || cleaned.startsWith("~/") || cleaned.startsWith("~\\") || isAbsolute(cleaned)) {
      if (warnOnEscape) {
        console.warn(
          `[agent] ${role} = ${JSON.stringify(raw)} in shared brainpick.toml points outside ${rootReal} — ` +
            "ignored (move external paths to brainpick.local.toml or BRAINPICK_AGENT_*)",
        );
      }
      return null;
    }
    const resolved = realOrResolve(resolve(rootReal, cleaned));
    if (!isWithin(rootReal, resolved)) {
      if (warnOnEscape) {
        console.warn(
          `[agent] ${role} = ${JSON.stringify(raw)} escapes ${rootReal} — ` +
            "ignored (move external paths to brainpick.local.toml or BRAINPICK_AGENT_*)",
        );
      }
      return null;
    }
    return resolved;
  }

  const expanded = expandTilde(cleaned, env);
  const candidate = isAbsolute(expanded) ? resolve(expanded) : resolve(rootReal, expanded);
  return realOrResolve(candidate);
}

export function inferConfigRoot(bundleRoot: string, config: Config): string {
  const resolvedBundle = resolve(bundleRoot);
  const rawRel = config.bundle.root;
  if (rawRel && !isAbsolute(rawRel)) {
    const normalized = posixNormpath(rawRel.replace(/\\/g, "/"));
    if (normalized && normalized !== ".") {
      const parts = normalized.split("/").filter((p) => p && p !== ".");
      const bundleParts = resolvedBundle.split(sep);
      if (
        parts.length > 0 &&
        bundleParts.length >= parts.length &&
        parts.every((p, i) => bundleParts[bundleParts.length - parts.length + i] === p)
      ) {
        const parent = resolve(resolvedBundle, ...parts.map(() => ".."));
        if (existsSync(join(parent, "brainpick.toml")) || existsSync(join(parent, LOCAL_CONFIG_FILE))) {
          return parent;
        }
      }
    }
  }
  return resolvedBundle;
}

export function resolveAgentPromptFiles(
  configRoot: string,
  config: Config,
  env: Env = process.env,
): AgentPromptFile[] {
  const base = resolve(configRoot);
  const found: AgentPromptFile[] = [];
  const pairs: Array<["persona" | "instructions", string]> = [
    ["persona", config.agent.persona],
    ["instructions", config.agent.instructions],
  ];
  for (const [role, raw] of pairs) {
    const resolved = resolvePromptPath(base, raw, role, env);
    if (resolved === null) continue;
    try {
      if (!statSync(resolved).isFile()) continue;
      const text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(resolved)).trim();
      if (text) found.push({ role, configured: raw, path: resolved, content: text });
    } catch {
      continue;
    }
  }
  return found;
}

export function renderAgentPrompt(configRoot: string, config: Config, env: Env = process.env): string | null {
  const files = resolveAgentPromptFiles(configRoot, config, env);
  return files.length > 0 ? files.map((f) => f.content).join("\n\n") : null;
}

export function renderFederatedAgentPrompt(
  brains: Array<{ configRoot: string; config: Config; isCortex: boolean; isHere: boolean }>,
  env: Env = process.env,
): string | null {
  const ordered = [
    ...brains.filter((b) => b.isCortex),
    ...brains.filter((b) => b.isHere && !b.isCortex),
  ];
  const targets = ordered.length > 0 ? ordered : brains.slice(0, 1);
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const entry of targets) {
    for (const item of resolveAgentPromptFiles(entry.configRoot, entry.config, env)) {
      if (seen.has(item.path)) continue;
      seen.add(item.path);
      parts.push(item.content);
    }
  }
  return parts.length > 0 ? parts.join("\n\n") : null;
}

export function agentExcludePatterns(
  bundleRoot: string,
  config: Config,
  configRoot?: string | null,
  env: Env = process.env,
): string[] {
  const resolvedBundle = realOrResolve(bundleRoot);
  const cfgRoot = configRoot ? resolve(configRoot) : inferConfigRoot(resolvedBundle, config);
  const patterns: string[] = [];
  const pairs: Array<["persona" | "instructions", string]> = [
    ["persona", config.agent.persona],
    ["instructions", config.agent.instructions],
  ];
  for (const [role, raw] of pairs) {
    const resolved = resolvePromptPath(cfgRoot, raw, role, env, false);
    if (resolved === null) continue;
    const rel = relative(resolvedBundle, resolved);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) continue;
    const posix = rel.split(sep).join("/");
    if (!patterns.includes(posix)) patterns.push(posix);
  }
  return patterns;
}

export function loadAgentPromptFiles(root: string, env: Env = process.env): AgentPromptFile[] {
  const resolved = resolve(root);
  return resolveAgentPromptFiles(resolved, loadConfig(resolved, env), env);
}
