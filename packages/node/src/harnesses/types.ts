/** Leaf types and helpers for modular harness adapters (zero internal imports). */
import { join } from "node:path";

export type HostConfigFormat = "mcpServers" | "opencode" | "codex";

export type Env = Record<string, string | undefined>;

export interface HostConfigSpec {
  hostName: string;
  displayPath: string;
  configPaths: (home: string, env: Env) => string[];
  format: HostConfigFormat;
}

export interface HarnessAdapter {
  name: string;
  label: string;
  defaultSkillsDir: string | null;
  dryRunSummary: string;
  renderInstructions: (root: string, baseCommand: string[], devHint: boolean) => string;
  hostConfig?: HostConfigSpec;
}

export function indent(text: string, prefix = "    "): string {
  return text
    .split("\n")
    .map((line) => prefix + line)
    .join("\n");
}

export function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, "'\"'\"'")}'`;
}

export function skillDestinationOf(adapter: HarnessAdapter): string | null {
  return adapter.defaultSkillsDir ? join(adapter.defaultSkillsDir, "brainpick", "SKILL.md") : null;
}
