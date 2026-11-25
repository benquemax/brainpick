/** Claude Code harness adapter. */
import { join } from "node:path";

import { loadAgentPromptFiles } from "../agent-prompt";
import { renderMcpSnippets } from "./snippets";
import type { HarnessAdapter } from "./types";

export function graphBeforeGrepHook(): string {
  const fragment = {
    hooks: {
      PreToolUse: [
        {
          matcher: "Grep|Glob",
          hooks: [
            {
              type: "command",
              command:
                "echo 'brainpick: consult the brain first — brain_search " +
                "or `brainpick search` before grepping' >&2",
            },
          ],
        },
      ],
    },
  };
  return JSON.stringify(fragment, null, 2);
}

export const claudeCodeAdapter: HarnessAdapter = {
  name: "claude-code",
  label: "Claude Code",
  defaultSkillsDir: join(".claude", "skills"),
  dryRunSummary: "print the graph-before-grep PreToolUse hook and the `claude mcp add` snippet",
  renderInstructions: (root, baseCommand, devHint) => {
    const parts = [
      "Paste into .claude/settings.json (settings are never edited for you):",
      "",
      graphBeforeGrepHook(),
      "",
      renderMcpSnippets(root, baseCommand, devHint),
    ];
    const promptFiles = loadAgentPromptFiles(root);
    if (promptFiles.length > 0) {
      parts.push(
        "",
        "Always-on [agent] persona/instructions — import into ~/.claude/CLAUDE.md (or project CLAUDE.md):",
        ...promptFiles.map((item) => `  @${item.path}`),
      );
    }
    return parts.join("\n");
  },
  hostConfig: {
    hostName: "claude-code",
    displayPath: "~/.claude.json",
    configPaths: (home) => [join(home, ".claude.json")],
    format: "mcpServers",
  },
};
