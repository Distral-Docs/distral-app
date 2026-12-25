import { execFileSync } from 'node:child_process';
import { Assistant } from '../lib/assistant.js';
import { pageFiles } from '../lib/invariants.js';
import { closeOffice, openOffice, type Company, type Office, type Scenario as OfficeScenario } from '../lib/office.js';
import type { Person } from '../lib/person.js';
import { prototype } from './1-prototype.js';
import { firstCustomers } from './2-first-customers.js';
import { firstOutage } from './3-first-outage.js';
import { growingTeam } from './4-growing-team.js';
import { versionTwo } from './5-version-two.js';

/** How big the docs were after a chapter, and which tools had written them. */
export interface Stage {
  chapter: string;
  pages: number;
  superseded: number;
  links: number;
  changes: Map<string, number>;
}

/**
 * Queuebird, a startup that sells background jobs as an API. Nobody there sits down to write
 * documentation: they brainstorm and build with whatever assistant they like, and ask it to
 * write down what came out. The simulation follows the docs from the first prototype to version 2.
 */
export interface Queuebird extends Office {
  /** Founder. Owner. Thinks out loud with Claude, codes with Claude Code. */
  nadia: Person;
  /** Backend engineer. Codes with Codex. */
  omar: Person;
  /** Frontend and docs. Brainstorms with Gemini CLI, codes in Cursor. */
  jia: Person;
  claude: Assistant;
  claudeCode: Assistant;
  codex: Assistant;
  gemini: Assistant;
  cursor: Assistant;
  /** Everything said in a session. None of it belongs in the docs word for word. */
  said: string[];
  stages: Stage[];
  /** Assistants of people who join later. */
  joined: Assistant[];
}

export type Chapter = OfficeScenario<Queuebird>;

const DOMAIN = 'queuebird.example';

async function open(): Promise<Queuebird> {
  const office = await openOffice('Queuebird', DOMAIN, { handle: 'nadia', name: 'Nadia Haddad' });
  const { server, owner: nadia, addPerson } = office;
  const omar = await addPerson('omar', 'Omar Lindqvist');
  const jia = await addPerson('jia', 'Jia Chen');
  // Every tool signs in the way it does on a laptop: a local port, or the app's own address scheme.
  const connect = (name: string, who: Person, redirectUrl: string, query?: string) =>
    Assistant.withSignIn(server.url, name, who.email, redirectUrl, query);
  return {
    ...office,
    nadia,
    omar,
    jia,
    claude: await connect('Claude', nadia, 'https://claude.ai/api/mcp/auth_callback'),
    claudeCode: await connect('Claude Code', nadia, 'http://localhost:54545/callback'),
    // plugins/codex/README.md suggests this toolset.
    codex: await connect('Codex', omar, 'http://127.0.0.1:1455/callback', '?tools=coding'),
    gemini: await connect('Gemini CLI', jia, 'http://localhost:7777/oauth/callback'),
    cursor: await connect('Cursor', jia, 'cursor://anysphere.cursor-mcp/oauth/callback'),
    said: [],
    stages: [],
    joined: [],
  };
}

/** Takes stock at the end of a chapter. */
export async function takeStock(world: Queuebird, chapter: string): Promise<void> {
  const { repoDir } = world.server;
  const files = pageFiles(repoDir);
  const log = execFileSync('git', ['-C', repoDir, '-c', `safe.directory=${repoDir}`, 'log', '--format=%(trailers:key=Distral-Client,valueonly)'], { encoding: 'utf8' });
  const changes = new Map<string, number>();
  for (const client of log.split('\n').map((l) => l.trim()).filter(Boolean)) changes.set(client, (changes.get(client) ?? 0) + 1);
  const graph = await world.owner.must('GET', '/api/graph');
  world.stages.push({
    chapter,
    pages: files.length,
    superseded: files.filter((f) => f.frontmatter.status === 'superseded').length,
    links: graph.edges.length,
    changes,
  });
}

function notes({ stages }: Queuebird): string {
  const last = stages.at(-1);
  if (!last) return '';
  const row = (cells: Array<string | number>) => `| ${cells.join(' | ')} |`;
  return [
    'How the documentation grew:',
    '',
    row(['After', 'Pages', 'Of them replaced', 'Links', 'Changes so far']),
    '| --- | --- | --- | --- | --- |',
    ...stages.map((s) => row([s.chapter, s.pages, s.superseded, s.links, [...s.changes.values()].reduce((a, b) => a + b, 0)])),
    '',
    `Who wrote it: ${[...last.changes].sort((a, b) => b[1] - a[1]).map(([client, n]) => `${client} ${n}`).join(', ')}.`,
  ].join('\n');
}

export const queuebird: Company<Queuebird> = {
  name: 'Queuebird',
  continuous: true,
  scenarios: [prototype, firstCustomers, firstOutage, growingTeam, versionTwo],
  open,
  close: (w, keepData) => closeOffice(w, [w.claude, w.claudeCode, w.codex, w.gemini, w.cursor, ...w.joined], keepData),
  notes,
};
