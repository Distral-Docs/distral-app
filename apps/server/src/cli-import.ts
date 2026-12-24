/**
 * Import command: reads an export from another tool, shows what an import
 * would do, and with --run imports it into a Distral server.
 *
 *   npm run import -- <export.zip | folder> [options]
 *   npm run import -- --from notion [options]
 *   npm run import -- --from confluence --site https://team.atlassian.net --space ENG [options]
 *
 * Options:
 *   --source <id>       Tool the export came from (default: auto). One of the ids listed by --help.
 *   --workspace <slug>  Workspace the pages go to (default: default).
 *   --folder <name>     Folder inside the workspace for the whole import, e.g. "from-obsidian".
 *   --json              Print the plan as JSON instead of a report.
 *   --out <dir>         Also write the converted pages and images to <dir>, to look through them.
 *   --server <url>      Distral server to import into, e.g. https://docs.example.com. Without it,
 *                       the dry run happens on this computer only.
 *   --run               Create the pages. Without it, nothing changes on the server.
 *
 * The server needs a token with knowledge:write, in DISTRAL_TOKEN (or --token, which
 * leaves it in your shell history).
 *
 * With --from, pages are fetched on this computer through the tool's API, with your own
 * token: NOTION_TOKEN (a Notion integration secret), or CONFLUENCE_EMAIL and
 * CONFLUENCE_TOKEN (an Atlassian API token). Those tokens never go to the Distral server.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { importers } from '@distral/core';

import { buildZipArchive } from '@distral/core';

const {
  IMPORT_SOURCES,
  planImport,
  readExport,
  renderPageBody,
  sourceTreeFromDirectory,
  sourceTreeFromZip,
  looksLikeZip,
  fetchNotionWorkspace,
  fetchConfluenceSpace,
  SourceTree,
} = importers;

interface Args {
  input?: string;
  source: string;
  workspace: string;
  folder?: string;
  json: boolean;
  out?: string;
  server?: string;
  token?: string;
  run: boolean;
  help: boolean;
  from?: 'notion' | 'confluence';
  site?: string;
  space?: string;
  email?: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { source: 'auto', workspace: 'default', json: false, run: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const value = () => {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error(`${arg} needs a value`);
      i += 1;
      return next;
    };
    if (arg === '--source') args.source = value();
    else if (arg === '--workspace') args.workspace = value();
    else if (arg === '--folder') args.folder = value();
    else if (arg === '--out') args.out = value();
    else if (arg === '--server') args.server = value();
    else if (arg === '--token') args.token = value();
    else if (arg === '--from') {
      const from = value();
      if (from !== 'notion' && from !== 'confluence') throw new Error('--from takes notion or confluence');
      args.from = from;
    } else if (arg === '--site') args.site = value();
    else if (arg === '--space') args.space = value();
    else if (arg === '--email') args.email = value();
    else if (arg === '--json') args.json = true;
    else if (arg === '--run') args.run = true;
    else if (arg === '--dry-run') continue; // The default; accepted so scripts can say so.
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`);
    else if (!args.input) args.input = arg;
    else throw new Error(`Unexpected argument ${arg}`);
  }
  return args;
}

function usage(): string {
  return [
    'Usage: npm run import -- <export.zip | folder> [--source auto] [--workspace default] [--folder name]',
    '                         [--json] [--out dir] [--server url [--run]]',
    '       npm run import -- --from notion [options]            (token in NOTION_TOKEN)',
    '       npm run import -- --from confluence --site https://team.atlassian.net --space KEY [options]',
    '                                                            (CONFLUENCE_EMAIL and CONFLUENCE_TOKEN)',
    '',
    'Shows what importing an export would create. With --server and --run, imports it.',
    'The server token goes in DISTRAL_TOKEN. Notion and Confluence tokens stay on this computer.',
    '',
    'Sources:',
    ...IMPORT_SOURCES.map((s) => `  ${s.id.padEnd(12)} ${s.label}: ${s.hint}`),
  ].join('\n');
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || (!args.input && !args.from)) {
    console.log(usage());
    return args.input || args.from || args.help ? 0 : 1;
  }
  if (args.input && args.from) throw new Error('Give an export or --from, not both.');
  if (args.run && !args.server) throw new Error('--run needs --server, the Distral server to import into.');
  if (args.from) return importFromApi(args);

  // npm runs workspace scripts from the workspace folder; resolve paths from where the command was typed.
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const input = path.resolve(cwd, args.input!);
  // Check and read through one open handle, so the path can't change between the two.
  let loaded;
  let isFolder = false;
  let zipBuffer: Buffer | null = null;
  const handle = await fs.open(input, 'r').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'EISDIR') return null; // Windows can't open a folder as a file.
    throw err;
  });
  try {
    isFolder = !handle || (await handle.stat()).isDirectory();
    if (isFolder) {
      loaded = await sourceTreeFromDirectory(input);
    } else {
      const buf = await handle!.readFile();
      if (!looksLikeZip(buf)) throw new Error(`${args.input} is neither a folder nor a ZIP file.`);
      zipBuffer = buf;
      loaded = sourceTreeFromZip(buf);
    }
  } finally {
    await handle?.close();
  }

  if (args.server) return importOnServer(args, path.basename(input), isFolder ? loaded.tree : null, zipBuffer);
  return planLocally(args, loaded.tree, loaded.skipped);
}

/** Fetches pages through the Notion or Confluence API, then plans or imports them like an export. */
async function importFromApi(args: Args): Promise<number> {
  const env = process.env;
  const progress = (p: { pages: number; total: number }) => {
    if (!args.json) process.stderr.write(`\rFetched ${p.pages} of ${p.total} pages`);
  };
  let snapshot: importers.SnapshotBuilder;
  if (args.from === 'notion') {
    const token = env.NOTION_TOKEN;
    if (!token) throw new Error('Set NOTION_TOKEN to the secret of a Notion integration that the pages are shared with.');
    snapshot = await fetchNotionWorkspace({ token, onProgress: progress });
  } else {
    const email = args.email ?? env.CONFLUENCE_EMAIL;
    const token = env.CONFLUENCE_TOKEN;
    if (!args.site || !args.space) throw new Error('--from confluence needs --site (like https://team.atlassian.net) and --space (the space key).');
    if (!email || !token) throw new Error('Set CONFLUENCE_EMAIL and CONFLUENCE_TOKEN (an API token from id.atlassian.com).');
    snapshot = await fetchConfluenceSpace({ siteUrl: args.site, spaceKey: args.space, email, token, onProgress: progress });
  }
  if (!args.json) process.stderr.write('\n');
  const name = `${args.from}${args.space ? `-${args.space}` : ''}.zip`;
  if (args.server) return importOnServer(args, name, null, await snapshot.toZip());
  return planLocally(args, new SourceTree(snapshot.build()), []);
}

async function planLocally(args: Args, tree: importers.SourceTree, skipped: Array<{ path: string; reason: string }>): Promise<number> {
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const exp = await readExport(tree, args.from ? 'auto' : args.source);
  exp.issues.unshift(...skipped.map((s) => ({ kind: 'skipped' as const, sourcePath: s.path, message: s.reason })));
  const plan = planImport(exp, { workspace: args.workspace, ...(args.folder ? { folder: args.folder } : {}) });

  if (args.out) await writePreview(path.resolve(cwd, args.out), plan, exp.files);

  if (args.json) {
    console.log(
      JSON.stringify(
        {
          report: plan.report,
          pages: plan.pages.map(({ body: _body, ...rest }) => rest),
          assets: plan.assets,
        },
        null,
        2,
      ),
    );
    return 0;
  }

  const lines = [formatReport(plan.report, plan.pages, 'on this computer')];
  if (args.out) lines.push('', `Converted pages written to ${args.out} for review.`);
  console.log(lines.join('\n'));
  return 0;
}

interface SessionView {
  id: string;
  state: string;
  report: importers.ImportReport | null;
  progress: { done: number; total: number; current: string | null };
  created: string[];
  run_issues: importers.ImportIssue[];
  error: string | null;
  chunk_size: number;
}

/** Uploads the export to a server, shows the server's dry run, and with --run imports it. */
async function importOnServer(
  args: Args,
  filename: string,
  folderTree: importers.SourceTree | null,
  zipBuffer: Buffer | null,
): Promise<number> {
  const token = process.env.DISTRAL_TOKEN ?? args.token;
  if (!token) throw new Error('Set DISTRAL_TOKEN to a token with knowledge:write for the server.');
  const base = args.server!.replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) throw new Error('--server must start with https:// (or http:// for a local server).');
  const call = async <T>(method: string, route: string, body?: string | Uint8Array, type = 'application/json'): Promise<T> => {
    const res = await fetch(`${base}/api${route}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': type } : {}) },
      ...(body ? { body } : {}),
    });
    const text = await res.text();
    let parsed: any = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { message: text.slice(0, 200) };
    }
    if (!res.ok) throw new Error(`${method} ${route}: ${parsed.message ?? parsed.error_description ?? res.status}`);
    return parsed as T;
  };

  const zip = folderTree
    ? await buildZipArchive(folderTree.files().map((f) => ({ name: f.path, data: Buffer.from(f.data) })))
    : zipBuffer!;

  let session = await call<SessionView>(
    'POST',
    '/import/sessions',
    JSON.stringify({
      workspace: args.workspace,
      source: args.from ? 'api-snapshot' : args.source,
      ...(args.folder ? { folder: args.folder } : {}),
      filename,
      size: zip.length,
    }),
  );
  for (let offset = 0; offset < zip.length; offset += session.chunk_size) {
    const part = zip.subarray(offset, offset + session.chunk_size);
    await call('PUT', `/import/sessions/${session.id}/upload?offset=${offset}`, part, 'application/octet-stream');
    if (!args.json) process.stderr.write(`\rUploaded ${Math.min(100, Math.round(((offset + part.length) / zip.length) * 100))}%`);
  }
  if (!args.json) process.stderr.write('\n');

  const plan = await call<{ session: SessionView; pages: Array<{ path: string; title: string }> }>(
    'POST',
    `/import/sessions/${session.id}/plan`,
  );
  if (!args.run) {
    if (args.json) console.log(JSON.stringify({ session: plan.session, pages: plan.pages }, null, 2));
    else console.log(formatReport(plan.session.report!, plan.pages, `on ${base}`) + `\n\nAdd --run to import. The upload is kept on the server for a day.`);
    return 0;
  }

  session = await call<SessionView>('POST', `/import/sessions/${session.id}/run`);
  while (session.state === 'running') {
    await new Promise((r) => setTimeout(r, 1000));
    session = await call<SessionView>('GET', `/import/sessions/${session.id}`);
    if (!args.json) process.stderr.write(`\rImported ${session.progress.done} of ${session.progress.total} pages`);
  }
  if (!args.json) process.stderr.write('\n');
  if (args.json) {
    console.log(JSON.stringify(session, null, 2));
  } else {
    const lines = [
      session.state === 'done'
        ? `Imported ${session.created.length} of ${session.progress.total} pages into "${args.workspace}" on ${base}.`
        : `The import stopped: ${session.error ?? session.state}. Run the same command again to carry on; pages already made are skipped.`,
    ];
    if (session.run_issues.length) {
      lines.push('', `Problems while importing (${session.run_issues.length}):`);
      for (const i of session.run_issues.slice(0, 40)) lines.push(`  ${i.sourcePath ? `${i.sourcePath}: ` : ''}${i.message}`);
    }
    console.log(lines.join('\n'));
  }
  return session.state === 'done' ? 0 : 1;
}

function formatReport(r: importers.ImportReport, pages: Array<{ path: string; title: string }>, where: string): string {
  const lines = [
    `Dry run ${where}: ${r.sourceLabel} export into workspace "${r.workspace}". Nothing was changed.`,
    '',
    `  Pages:            ${r.pages}`,
    `  Images:           ${r.images}`,
    `  Links rewritten:  ${r.linksRewritten}`,
    `  Links not found:  ${r.linksUnresolved}`,
    `  Files left out:   ${r.filesSkipped}`,
    '',
    'Pages:',
    ...pages.slice(0, 40).map((p) => `  ${p.path}  (${p.title})`),
    ...(pages.length > 40 ? [`  ... and ${pages.length - 40} more (use --json for all)`] : []),
  ];
  const notable = r.issues.filter((i) => i.kind !== 'info');
  if (notable.length) {
    lines.push('', `What didn't come along as it was (${notable.length}):`);
    for (const issue of notable.slice(0, 40)) lines.push(`  ${issue.sourcePath ? `${issue.sourcePath}: ` : ''}${issue.message}`);
    if (notable.length > 40) lines.push(`  ... and ${notable.length - 40} more (use --json for all)`);
  }
  return lines.join('\n');
}

/** Writes each planned page as Markdown with simple frontmatter, and the images it uses, under `dir`. */
async function writePreview(dir: string, plan: importers.ImportPlan, files: importers.SourceTree): Promise<void> {
  const urls = new Map<string, string>();
  for (const asset of plan.assets) {
    const target = `assets/${asset.key}`;
    await fs.mkdir(path.join(dir, path.dirname(target)), { recursive: true });
    await fs.writeFile(path.join(dir, target), files.get(asset.key)!.data);
    urls.set(asset.key, target);
  }
  for (const page of plan.pages) {
    const depth = page.path.split('/').length - 1;
    const rel = new Map([...urls].map(([k, v]) => [k, `${'../'.repeat(depth)}${v.split('/').map(encodeURIComponent).join('/')}`]));
    const front = [
      '---',
      `title: ${JSON.stringify(page.title)}`,
      `page_type: ${page.pageType}`,
      `tags: ${JSON.stringify(page.tags)}`,
      ...(page.createdAt ? [`created_at: ${page.createdAt}`] : []),
      ...(page.updatedAt ? [`updated_at: ${page.updatedAt}`] : []),
      ...(page.author ? [`author: ${JSON.stringify(page.author)}`] : []),
      '---',
      '',
    ].join('\n');
    await fs.mkdir(path.join(dir, path.dirname(page.path)), { recursive: true });
    await fs.writeFile(path.join(dir, page.path), `${front}# ${page.title}\n\n${renderPageBody(page, rel)}\n`);
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  },
);
