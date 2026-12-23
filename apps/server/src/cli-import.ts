/**
 * Import command: reads an export from another tool and shows what an import
 * would do, without changing anything.
 *
 *   npm run import -- <export.zip | folder> [options]
 *
 * Options:
 *   --source <id>       Tool the export came from (default: auto). One of the ids listed by --help.
 *   --workspace <slug>  Workspace the pages would go to (default: default).
 *   --folder <name>     Folder inside the workspace for the whole import, e.g. "from-obsidian".
 *   --json              Print the plan as JSON instead of a report.
 *   --out <dir>         Also write the converted pages and images to <dir>, to look through them.
 *
 * Running the import against a server is the next step of the migration work.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { importers } from '@distral/core';

const { IMPORT_SOURCES, planImport, readExport, renderPageBody, sourceTreeFromDirectory, sourceTreeFromZip, looksLikeZip } =
  importers;

interface Args {
  input?: string;
  source: string;
  workspace: string;
  folder?: string;
  json: boolean;
  out?: string;
  help: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { source: 'auto', workspace: 'default', json: false, help: false };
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
    else if (arg === '--json') args.json = true;
    else if (arg === '--dry-run') continue; // Every run is a dry run for now; accepted so scripts can say so.
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`);
    else if (!args.input) args.input = arg;
    else throw new Error(`Unexpected argument ${arg}`);
  }
  return args;
}

function usage(): string {
  return [
    'Usage: npm run import -- <export.zip | folder> [--source auto] [--workspace default] [--folder name] [--json] [--out dir]',
    '',
    'Shows what importing an export would create. Nothing is changed.',
    '',
    'Sources:',
    ...IMPORT_SOURCES.map((s) => `  ${s.id.padEnd(12)} ${s.label}: ${s.hint}`),
  ].join('\n');
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.input) {
    console.log(usage());
    return args.input || args.help ? 0 : 1;
  }

  // npm runs workspace scripts from the workspace folder; resolve paths from where the command was typed.
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const input = path.resolve(cwd, args.input);
  // Check and read through one open handle, so the path can't change between the two.
  let loaded;
  let isFolder = false;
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
      loaded = sourceTreeFromZip(buf);
    }
  } finally {
    await handle?.close();
  }

  const exp = await readExport(loaded.tree, args.source);
  exp.issues.unshift(...loaded.skipped.map((s) => ({ kind: 'skipped' as const, sourcePath: s.path, message: s.reason })));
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

  const r = plan.report;
  const lines = [
    `Dry run: ${r.sourceLabel} export into workspace "${r.workspace}". Nothing was changed.`,
    '',
    `  Pages:            ${r.pages}`,
    `  Images:           ${r.images}`,
    `  Links rewritten:  ${r.linksRewritten}`,
    `  Links not found:  ${r.linksUnresolved}`,
    `  Files left out:   ${r.filesSkipped}`,
    '',
    'Pages:',
    ...plan.pages.slice(0, 40).map((p) => `  ${p.path}  (${p.title})`),
    ...(plan.pages.length > 40 ? [`  ... and ${plan.pages.length - 40} more (use --json for all)`] : []),
  ];
  const notable = r.issues.filter((i) => i.kind !== 'info');
  if (notable.length) {
    lines.push('', `What didn't come along as it was (${notable.length}):`);
    for (const issue of notable.slice(0, 40)) lines.push(`  ${issue.sourcePath ? `${issue.sourcePath}: ` : ''}${issue.message}`);
    if (notable.length > 40) lines.push(`  ... and ${notable.length - 40} more (use --json for all)`);
  }
  if (args.out) lines.push('', `Converted pages written to ${args.out} for review.`);
  console.log(lines.join('\n'));
  return 0;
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
