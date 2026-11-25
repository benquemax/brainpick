/** Modular harness adapters — one small module per agent host, zero circular imports.
 *
 * Adding a new harness means adding one module here and registering it in
 * `HARNESSES` — `integrate.ts`, `federation.ts`, and `cli.ts` derive targets
 * and host configs dynamically from this registry.
 */
import { join } from "node:path";

import { antigravityAdapter } from "./antigravity";
import { claudeCodeAdapter } from "./claude-code";
import { claudeDesktopAdapter } from "./claude-desktop";
import { dshAdapter } from "./dsh";
import { opencodeAdapter } from "./opencode";
import { type HarnessAdapter, type HostConfigFormat, type HostConfigSpec, skillDestinationOf } from "./types";

export type { HarnessAdapter, HostConfigFormat, HostConfigSpec };
export { skillDestinationOf };

const ORDERED: readonly HarnessAdapter[] = [
  claudeCodeAdapter,
  claudeDesktopAdapter,
  opencodeAdapter,
  dshAdapter,
  antigravityAdapter,
];

export const HARNESSES: Readonly<Record<string, HarnessAdapter>> = Object.fromEntries(
  ORDERED.map((adapter) => [adapter.name, adapter]),
);

const EXTRA_HOST_CONFIGS: readonly HostConfigSpec[] = [
  {
    hostName: "codex",
    displayPath: "~/.codex/config.toml",
    configPaths: (home) => [join(home, ".codex", "config.toml")],
    format: "codex",
  },
  {
    hostName: "cursor",
    displayPath: "~/.cursor/mcp.json",
    configPaths: (home) => [join(home, ".cursor", "mcp.json")],
    format: "mcpServers",
  },
];

export function getHarness(name: string): HarnessAdapter | undefined {
  return HARNESSES[name];
}

export function hostConfigSpecs(): HostConfigSpec[] {
  const fromHarnesses = ORDERED.map((h) => h.hostConfig).filter((c): c is HostConfigSpec => c !== undefined);
  return [...fromHarnesses, ...EXTRA_HOST_CONFIGS];
}

export function hostConfigLabels(): string {
  const labels = hostConfigSpecs().map((spec) => spec.displayPath);
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} or ${labels[labels.length - 1]}`;
}
