/** OpenCode harness adapter. */
import { join } from "node:path";

import { loadAgentPromptFiles } from "../agent-prompt";
import { renderMcpSnippets } from "./snippets";
import type { HarnessAdapter } from "./types";

export const opencodeAdapter: HarnessAdapter = {
  name: "opencode",
  label: "OpenCode",
  defaultSkillsDir: join(".opencode", "skills"),
  dryRunSummary: "print the opencode.json MCP snippet",
  renderInstructions: (root, baseCommand, devHint) => {
    const parts = [
      "Add the MCP server to opencode.json (merging JSON is left to you):",
      "",
      renderMcpSnippets(root, baseCommand, devHint),
    ];
    const promptFiles = loadAgentPromptFiles(root);
    if (promptFiles.length > 0) {
      const inc = { instructions: promptFiles.map((item) => item.path) };
      parts.push("", "Always-on [agent] persona/instructions — merge into opencode.json:", JSON.stringify(inc, null, 2));
    }
    return parts.join("\n");
  },
  hostConfig: {
    hostName: "opencode",
    displayPath: "opencode.json",
    configPaths: (home) => [join(home, ".config", "opencode", "opencode.json")],
    format: "opencode",
  },
};
