/** DeepSeek Harness (dsh) adapter. */
import { join } from "node:path";

import { loadAgentPromptFiles } from "../agent-prompt";
import type { HarnessAdapter } from "./types";

export function renderDshSnippet(root: string, baseCommand: string[], _devHint = false): string {
  const command = [...baseCommand, "mcp", "--root", root];
  const entry = [
    "    - id: mcp-brainpick",
    "      name: '@deepseek-ai/dsh-mcp-client'",
    "      config:",
    "        serverName: brainpick",
    "        transport: stdio",
    `        command: ${command[0]}`,
    `        args: ${JSON.stringify(command.slice(1))}`,
    "        failOnStartupError: false",
  ].join("\n");
  const parts = [
    "Wire brainpick into DeepSeek Harness (dsh):",
    "",
    "  Add this insert entry to your web profile's cordis.patch.yml",
    "  (~/.dsh/profiles/web/cordis.patch.yml), then restart the service",
    "  (e.g. systemctl --user restart dsh.service) and hard-refresh:",
    "",
    "  - insert:",
    entry,
    "",
    "  Federated (one row for your cortex + every registered implant): drop --root from args.",
    "  Tools then surface as mcp__brainpick__brain_* — brain_overview first,",
    "  then brain_search / brain_read / brain_neighbors.",
  ];
  const promptFiles = loadAgentPromptFiles(root);
  if (promptFiles.length > 0) {
    parts.push(
      "",
      "  Always-on [agent] persona/instructions (injected via MCP instructions, or mount/symlink into your dsh prompt):",
      ...promptFiles.map((item) => `    ${item.role}: ${item.path}`),
    );
  }
  return parts.join("\n");
}

export const dshAdapter: HarnessAdapter = {
  name: "dsh",
  label: "DeepSeek Harness (dsh)",
  defaultSkillsDir: join(".claude", "skills"),
  dryRunSummary: "print the cordis.patch.yml insert for @deepseek-ai/dsh-mcp-client",
  renderInstructions: renderDshSnippet,
};
