/** Claude Desktop harness adapter. */
import { join } from "node:path";

import { loadAgentPromptFiles } from "../agent-prompt";
import { type Env, type HarnessAdapter, indent } from "./types";

function claudeDesktopPaths(home: string, env: Env): string[] {
  const paths = [
    join(home, ".config", "Claude", "claude_desktop_config.json"),
    join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json"),
  ];
  const appdata = env["APPDATA"];
  if (appdata) {
    paths.push(join(appdata, "Claude", "claude_desktop_config.json"));
  } else {
    paths.push(join(home, "AppData", "Roaming", "Claude", "claude_desktop_config.json"));
  }
  return paths;
}

export const claudeDesktopAdapter: HarnessAdapter = {
  name: "claude-desktop",
  label: "Claude Desktop",
  defaultSkillsDir: null,
  dryRunSummary: "print the claude_desktop_config.json MCP snippet",
  renderInstructions: (root, baseCommand) => {
    const single = [...baseCommand, "mcp", "--root", root];
    const federated = [...baseCommand, "mcp"];
    const singleCfg = { mcpServers: { brainpick: { command: single[0], args: single.slice(1) } } };
    const fedCfg = { mcpServers: { brainpick: { command: federated[0], args: federated.slice(1) } } };
    const parts = [
      "Add to claude_desktop_config.json (settings are never edited for you):",
      "  Linux:   ~/.config/Claude/claude_desktop_config.json",
      "  macOS:   ~/Library/Application Support/Claude/claude_desktop_config.json",
      "  Windows: %APPDATA%\\Claude\\claude_desktop_config.json",
      "",
      "  Single bundle:",
      indent(JSON.stringify(singleCfg, null, 2)),
      "",
      "  Federated (recommended — fronts your cortex + every registered implant):",
      `    brainpick register ${root}`,
      indent(JSON.stringify(fedCfg, null, 2)),
      "",
      "  Tip: GUI apps often omit ~/.local/bin from PATH — use the full path to `brainpick` if needed.",
    ];
    const promptFiles = loadAgentPromptFiles(root);
    if (promptFiles.length > 0) {
      const names = promptFiles.map((item) => item.configured).join(", ");
      parts.push(
        "",
        `  Always-on [agent] files (${names}) are injected automatically via MCP instructions on connect.`,
      );
    }
    return parts.join("\n");
  },
  hostConfig: {
    hostName: "claude-desktop",
    displayPath: "claude_desktop_config.json",
    configPaths: claudeDesktopPaths,
    format: "mcpServers",
  },
};
