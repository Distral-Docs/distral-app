import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import type { Checks } from './checks.js';
import type { Office } from './office.js';

export interface PageFile {
  path: string;
  frontmatter: Record<string, any>;
  body: string;
}

export function pageFiles(repoDir: string): PageFile[] {
  return (fs.readdirSync(path.join(repoDir, 'wiki'), { recursive: true }) as string[])
    .filter((file) => file.endsWith('.md'))
    .map((file) => {
      const pagePath = `wiki/${file.split(path.sep).join('/')}`;
      const text = fs.readFileSync(path.join(repoDir, pagePath), 'utf8');
      const end = text.indexOf('\n---', 4);
      return { path: pagePath, frontmatter: YAML.parse(text.slice(4, end)) as Record<string, any>, body: text.slice(end + 4) };
    })
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}

export function flattenTree(nodes: any[]): any[] {
  return nodes.flatMap((n) => (n.type === 'dir' ? flattenTree(n.children ?? []) : [n]));
}

/**
 * What must be true of any wiki at any moment, whatever people just did. Runs after every
 * scenario and compares the Git repository on disk with what the server says.
 */
export async function checkInvariants(world: Office, check: Checks, when: string): Promise<void> {
  const { server, owner } = world;
  // Something that broke in one scenario is still broken after the next. Report it once.
  const newProblems = (text: string, problems: string[]) => {
    const fresh = problems.filter((p) => !world.reportedProblems.has(`${text}: ${p}`));
    for (const p of fresh) world.reportedProblems.add(`${text}: ${p}`);
    check.same(claim(text), fresh, []);
  };
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', server.repoDir, '-c', `safe.directory=${server.repoDir}`, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const claim = (text: string) => `${when}: ${text}`;

  check.same(claim('the Git working tree has no uncommitted leftovers'), git('status', '--porcelain').trim(), '');

  const files = pageFiles(server.repoDir);
  const byId = Map.groupBy(files, (f) => f.frontmatter.id as string);
  newProblems(
    'no two pages share an id',
    [...byId.values()].filter((same) => same.length > 1).map((same) => same.map((f) => f.path).join(' and ')),
  );
  newProblems(
    "every page's workspace is the folder it is in",
    files
      .filter((f) => f.path.split('/').length > 2 && f.frontmatter.workspace !== f.path.split('/')[1])
      .map((f) => `${f.path} says ${f.frontmatter.workspace}`),
  );

  const tree = await owner.must('GET', '/api/tree');
  const listed = flattenTree(tree.pages).map((n) => [n.path, n.page_id, n.title]);
  check.same(
    claim('the page list matches the files in Git'),
    listed.sort((a, b) => (a[0] < b[0] ? -1 : 1)),
    files.filter((f) => f.path.split('/').length <= 6).map((f) => [f.path, f.frontmatter.id, f.frontmatter.title]),
  );
  check.same(claim('the page count matches the files in Git'), tree.total_pages, files.length);

  const graph = await owner.must('GET', '/api/graph');
  check.same(claim('the graph shows every page once'), graph.nodes.map((n: any) => n.path).sort(), files.map((f) => f.path).sort());
  newProblems(
    'no link is broken that nobody broke on purpose',
    graph.unresolved.filter((l: any) => !world.expectedBrokenLinks.has(l.target)).map((l: any) => `${l.source} → ${l.target}`),
  );

  const audit = await owner.must('GET', '/api/audit/verify');
  check.that(claim('the audit log chain is unbroken'), audit.valid, audit);
  newProblems('the server logged no internal errors', server.errors());
}

/** The search index can always be rebuilt from Git, and says the same afterwards. */
export async function checkRebuild(world: Office, check: Checks): Promise<void> {
  const { owner } = world;
  const snapshot = async () => {
    const [tree, graph, freshness] = await Promise.all([
      owner.must('GET', '/api/tree'),
      owner.must('GET', '/api/graph'),
      owner.must('GET', '/api/freshness'),
    ]);
    const strip = ({ revision: _r, ...rest }: any) => rest;
    const key = (e: any) => JSON.stringify(e);
    return {
      pages: flattenTree(tree.pages).map(strip).map(key).sort(),
      edges: graph.edges.map(key).sort(),
      unresolved: graph.unresolved.map(key).sort(),
      freshness: freshness.summary,
    };
  };
  const before = await snapshot();
  await owner.must('POST', '/api/admin/rebuild-index', {});
  const after = await snapshot();
  for (const part of ['pages', 'edges', 'unresolved'] as const) {
    const lost = before[part].filter((x: string) => !after[part].includes(x));
    const gained = after[part].filter((x: string) => !before[part].includes(x));
    check.same(`Rebuilding the index from Git changes no ${part}`, { lost, gained }, { lost: [], gained: [] });
  }
  check.same('Rebuilding the index from Git changes no freshness counts', after.freshness, before.freshness);
}
