import * as fs from 'fs';
import * as path from 'path';

export const content = `## Quick start

### Give your agent a brain — paste one prompt

Agentic setup is the primary path: your coding agent installs brainpick,
compiles the brain, and wires itself to it. Paste this to the agent:

> Install brainpick (\`uv tool install brainpick\`, or \`pipx install
> brainpick\`). In the repo that holds (or should hold) the
> markdown knowledge base, run \`brainpick init\` — it detects the bundle,
> detects an embedding backend if one is reachable, writes the config, and
> compiles tier 1. If there is no bundle yet, it hands off to henxels:
> \`uvx henxels init --template brainpick-brain\` for a brain (an agent's
> memory in \`_brain/\`) or \`uvx henxels init --template okf-llm-wiki\` for a
> plain wiki (\`_wiki/\`); then run \`brainpick init\` again. Then run
> \`brainpick integrate claude-code\` (or \`claude-desktop\`, \`opencode\`, \`dsh\`, \`antigravity\`, or \`agents-md\`)
> to install the Agent Skill, print the MCP snippet — wire it into the harness
> config — and install the brain ritual in AGENTS.md: pull and compile at
> session start, consult the brain before answering, commit and push before
> finishing. Register the bundle so a single entry fronts the whole brain:
> \`brainpick register . --implant\`, plus \`brainpick register ~/brain
> --cortex\` if I have a personal brain of my own. From then on, consult the
> brain before grepping: \`brain_overview\` first, then \`brain_search\`,
> \`brain_read\`, \`brain_neighbors\`. Finally commit the bundle and the
> brainpick config, and push.

Already have a brain? \`brainpick whats-new\` prints what changed since it was
last compiled and a numbered *Do next* — walk it top to bottom and the brain
is current ([Upgrading a brain](https://github.com/benquemax/brainpick/blob/main/docs/upgrading.md)).

No server appears anywhere in that flow: agents talk to \`brainpick mcp\`
over stdio, spawned on demand by the harness itself. The read tools also
exist as plain CLI verbs (\`brainpick search\` · \`read\` · \`neighbors\` ·
\`overview\`) for shells, scripts, and CI.

### Manual install

The same journey by hand:

\`\`\`bash
uv tool install brainpick        # or: pipx install brainpick
brainpick init                   # detect bundle + backends, write config, compile T1
brainpick integrate claude-code  # Agent Skill + the MCP wiring snippet
brainpick register . --implant   # plug this bundle in (--cortex for your own brain)
brainpick search "anything"      # the brain answers from the terminal
\`\`\`

One-shot flavor works too: \`uvx brainpick init\`.

### No wiki yet, or a messy one? henxels drives

A brand-new brain or wiki — [henxels](https://github.com/benquemax/henxels)
scaffolds it and installs the contract that keeps every future write true
to the format:

\`\`\`bash
uvx henxels init --template brainpick-brain    # a brain: _brain/ + contract + brainpick.toml
uvx henxels init --template okf-llm-wiki       # a wiki: _wiki/ + contract (--wiki-dir docs to govern docs/)
\`\`\`

Say to your agent "install brainpick here, I want a brain" (or "a wiki") and
these are the two commands it runs; \`brainpick init\` names them whenever it
finds no bundle.

An existing folder of markdown: \`henxels init\` installs the contract and
\`henxels check --all\` prints your migration checklist — instructive, one
fix at a time, and an agent can work the list.

### The GUI — see what your agent sees (optional)

Everything above is the whole product as far as agents are concerned. The
GUI is for the humans: the **holographic brain** — search, spin, and
time-travel the same compiled graph the agents walk, updating live with
every write. Nice to have, never required.

- **Zero install** — the [live demo](https://benquemax.github.io/brainpick/)
  is this repo's own docs wiki, baked into a static snapshot and redeployed
  with every release: the real UI, searchable, with the full time machine,
  served by GitHub Pages with no engine behind it.
- **One command** — \`brainpick serve --root docs --open\` opens the UI over
  any compiled brain.
- **The desktop app** — grab an installer from the
  [latest release](https://github.com/benquemax/brainpick/releases): Linux
  \`Brainpick_*.AppImage\` (\`chmod +x\`, needs system \`webkit2gtk-4.1\`),
  macOS \`Brainpick_*.dmg\` (right-click → Open; the build is unsigned),
  Windows \`Brainpick_*.msi\` (SmartScreen → More info → Run anyway). First
  launch seeds a **demo brain** — remove it any time; it never comes back.
  **Add a brain** takes a repo URL or a local folder, and for a not-yet-OKF
  folder hands you a paste-ready prompt for your coding agent. Prefer a
  terminal or a NAS? The same service runs headless as \`brainpickd start\`;
  \`BRAINPICK_NO_DEMO=1\` skips the demo seed.

### Contributors: run the engines from a checkout

Both engines work straight from a clone — Python (the reference
implementation, and the published package) and native Node, no Python
required. The npm registry publish is
[deliberately parked](https://github.com/benquemax/brainpick/blob/main/docs/reference/adr/pypi-first-release.md)
until there is npm-side demand; the engine itself is a full native peer:

\`\`\`bash
cd packages/python && uv run brainpick serve --root ../../docs --open   # Python
npm run build -w packages/node && node packages/node/dist/cli.js serve --root docs --open   # Node
\`\`\`
`;

export const validate = async () => {
  const root = path.join(__dirname, '..');
  const vision = fs.readFileSync(path.join(root, '_vision.md'), 'utf-8');

  // The pip one-liner stays in sync with _vision.md; the npm publish is
  // parked by ADR, so the quick start must say so instead of promising npx.
  for (const cmd of ['uvx brainpick']) {
    if (!content.includes(cmd)) {
      throw new Error(`Quick start must show "${cmd}"`);
    }
    if (!vision.includes(cmd)) {
      throw new Error(`Quick start promises "${cmd}" but _vision.md does not mention it`);
    }
  }
  const parkedAdr = 'docs/reference/adr/pypi-first-release.md';
  if (content.includes('npm i -g brainpick') || content.includes('npx brainpick')) {
    throw new Error(`npm install paths are parked (${parkedAdr}) — unpark the ADR before promising them`);
  }
  if (!fs.existsSync(path.join(root, ...parkedAdr.split('/')))) {
    throw new Error(`Quick start leans on ${parkedAdr} but the ADR does not exist`);
  }
  if (!content.includes('reference/adr/pypi-first-release.md')) {
    throw new Error('Quick start must link the ADR that parks the npm publish');
  }

  // The onboarding paths must name their real tools: the releases page (the
  // app), henxels' scaffold (a new brain) and check (migration).
  for (const anchor of [
    'github.com/benquemax/brainpick/releases',
    'uvx henxels init --template okf-llm-wiki',
    'uvx henxels init --template brainpick-brain',
    'henxels check --all',
  ]) {
    if (!content.includes(anchor)) {
      throw new Error(`Quick start must document "${anchor}"`);
    }
  }

  // The documented engine commands must exist in the actual CLI — including
  // the agentic path's verbs (init, integrate, mcp, the query mirrors).
  const cli = fs.readFileSync(
    path.join(root, 'packages', 'python', 'src', 'brainpick', 'cli.py'),
    'utf-8',
  );
  for (const flag of ['"serve"', '--root', '--open', '"init"', '"integrate"', '"mcp"', '"search"', '"register"']) {
    if (!cli.includes(flag)) {
      throw new Error(`Quick start documents ${flag} but the CLI source does not define it`);
    }
  }
  const integrateSource = [
    cli,
    fs.readFileSync(path.join(root, 'packages', 'python', 'src', 'brainpick', 'integrate.py'), 'utf-8'),
    ...fs
      .readdirSync(path.join(root, 'packages', 'python', 'src', 'brainpick', 'harnesses'))
      .filter((f) => f.endsWith('.py'))
      .map((f) => fs.readFileSync(path.join(root, 'packages', 'python', 'src', 'brainpick', 'harnesses', f), 'utf-8')),
  ].join('\n');
  for (const target of ['claude-code', 'claude-desktop', 'opencode', 'dsh', 'antigravity', 'agents-md']) {
    if (!integrateSource.includes(target)) {
      throw new Error(`Quick start offers integrate target "${target}" but the CLI does not`);
    }
  }

  // The agentic prompt names MCP tools — they must exist in the MCP server.
  const mcp = fs.readFileSync(
    path.join(root, 'packages', 'python', 'src', 'brainpick', 'mcp_server.py'),
    'utf-8',
  );
  for (const tool of ['brain_overview', 'brain_search', 'brain_read', 'brain_neighbors']) {
    if (!mcp.includes(tool)) {
      throw new Error(`Quick start names MCP tool "${tool}" but mcp_server.py does not define it`);
    }
  }

  // The live-demo promise must be backed by real machinery: the Pages URL,
  // the exporter it names, and the release job that redeploys it.
  if (!content.includes('benquemax.github.io/brainpick')) {
    throw new Error('Quick start must link the GitHub Pages live demo');
  }
  if (!fs.existsSync(path.join(root, 'scripts', 'build-static-site.mjs'))) {
    throw new Error('The live demo needs scripts/build-static-site.mjs — it is gone');
  }
  const pagesWorkflow = fs.readFileSync(
    path.join(root, '.github', 'workflows', 'pages.yml'),
    'utf-8',
  );
  if (!pagesWorkflow.includes('tags: ["v*"]') || !pagesWorkflow.includes('build-static-site.mjs')) {
    throw new Error(
      '"redeployed with every release" requires pages.yml to run build-static-site.mjs on v* tags',
    );
  }

  // Self-expiring: once the Node engine can serve, the quick start must show
  // the npm-side dev path too.
  const nodeServe = path.join(root, 'packages', 'node', 'src', 'serve');
  if (fs.existsSync(nodeServe) && !content.includes('packages/node')) {
    throw new Error(
      'The Node engine serves now — add its dev quick start (node packages/node/dist/cli.js …)',
    );
  }
};

export const errorContent = `
[Validation Failed] The "Quick start" section is out of date.

The onboarding paths must name their real tools — the agentic prompt's verbs
(\`brainpick init\`, \`integrate\`, \`mcp\`, the query mirrors) and the MCP
tools it names must exist in the engine sources, henxels' scaffold and check
commands must be shown, and the uvx/npx one-liners stay in sync with
_vision.md. Edit README.md.codx/quickStartComing.ts, then run
\`npx codumentation build\`.
`;
