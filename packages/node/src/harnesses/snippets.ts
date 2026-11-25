/** Shared MCP configuration snippet builder (leaf module — never imports scaffold). */
import { indent } from "./types";

export function renderMcpSnippets(bundle: string, baseCommand: string[], devHint = false): string {
  const command = [...baseCommand, "mcp", "--root", bundle];
  const generic = { mcpServers: { brainpick: { command: command[0], args: command.slice(1) } } };
  const opencode = { mcp: { brainpick: { type: "local", command, enabled: true } } };
  const parts = [
    "Hand these keys to your agents:",
    "",
    "  Claude Code",
    `    claude mcp add brainpick -- ${command.join(" ")}`,
    "",
    "  any MCP host (stdio JSON)",
    indent(JSON.stringify(generic, null, 2)),
    "",
    "  opencode (opencode.json)",
    indent(JSON.stringify(opencode, null, 2)),
  ];
  if (devHint) {
    parts.push("", `  ○ once published this shrinks to: npx brainpick mcp --root ${bundle}`);
  }
  parts.push(
    "",
    "  Several brains? Register each once and drop --root (spec/75):",
    `    brainpick register ${bundle}          # this one`,
    "    brainpick register ~/brain --user   # your personal brain (scope 'me')",
    `    claude mcp add brainpick --scope user -- ${[...baseCommand, "mcp"].join(" ")}`,
    "  One entry fronts every registered brain plus the project you're in.",
  );
  return parts.join("\n");
}
