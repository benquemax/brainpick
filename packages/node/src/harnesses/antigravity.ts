/** Antigravity harness adapter. */
import { basename, join } from "node:path";

import { loadAgentPromptFiles } from "../agent-prompt";
import { type HarnessAdapter, indent, shellQuote } from "./types";

function rulePrefix(root: string): string {
  return (
    basename(root)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "brainpick"
  );
}

export function antigravityHooksFragment(): string {
  const sessionJson = JSON.stringify({
    injectSteps: [
      {
        systemMessage: {
          systemMessage:
            "Consult the brainpick MCP tools (brain_overview, brain_search, brain_read) " +
            "before grepping files or answering from memory.",
        },
      },
    ],
  });
  const pretoolJson = JSON.stringify({
    decision: "allow",
    reason: "brainpick: consult brain_search before grepping",
  });
  const fragment = {
    brainpick: {
      SessionStart: [
        {
          type: "command",
          command: `printf '%s\\n' '${sessionJson}'`,
        },
      ],
      PreToolUse: [
        {
          matcher: "grep_search|find_by_name",
          hooks: [
            {
              type: "command",
              command: `printf '%s\\n' '${pretoolJson}'`,
            },
          ],
        },
      ],
    },
  };
  return JSON.stringify(fragment, null, 2);
}

export const antigravityAdapter: HarnessAdapter = {
  name: "antigravity",
  label: "Antigravity",
  defaultSkillsDir: join(".agents", "skills"),
  dryRunSummary: "print the Antigravity mcp_config.json and hooks.json snippets",
  renderInstructions: (root, baseCommand) => {
    const federated = [...baseCommand, "mcp"];
    const single = [...baseCommand, "mcp", "--root", root];
    const fedCfg = { mcpServers: { brainpick: { command: federated[0], args: federated.slice(1) } } };
    const singleCfg = { mcpServers: { brainpick: { command: single[0], args: single.slice(1) } } };
    const parts = [
      "Wire brainpick into Antigravity (~/.gemini/config/mcp_config.json):",
      "",
      "  Federated (recommended — fronts cortex + every registered implant + active workspace):",
      `    brainpick register --implant ${shellQuote(root)}`,
      indent(JSON.stringify(fedCfg, null, 2)),
      "",
      "  Single bundle:",
      indent(JSON.stringify(singleCfg, null, 2)),
      "",
      "  Tip: Antigravity often omits ~/.local/bin from PATH — use the full path to `brainpick`.",
      "  Prefer a symlink over copying the global skill (for stable local installs):",
      `    brainpick integrate antigravity --root ${shellQuote(root)} --target ~/.gemini/config/skills --link`,
      "",
      "  Optional lifecycle hooks (~/.gemini/config/hooks.json or .agents/hooks.json):",
      indent(antigravityHooksFragment()),
      "",
      "  Native plugin bundle: see integrations/antigravity/ in the brainpick repository.",
    ];
    const promptFiles = loadAgentPromptFiles(root);
    if (promptFiles.length > 0) {
      const prefix = rulePrefix(root);
      parts.push(
        "",
        "  Always-on [agent] persona/instructions (config-level, not indexed):",
        "    MCP instructions carry these automatically; to also mount as always-on rules:",
        ...promptFiles.map(
          (item) => `    ln -sfn ${shellQuote(item.path)} ~/.gemini/config/rules/${shellQuote(`${prefix}-${basename(item.path)}`)}`,
        ),
      );
    }
    return parts.join("\n");
  },
  hostConfig: {
    hostName: "antigravity",
    displayPath: "~/.gemini/config/mcp_config.json",
    configPaths: (home) => [join(home, ".gemini", "config", "mcp_config.json")],
    format: "mcpServers",
  },
};
