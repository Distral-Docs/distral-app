import { ZipFile } from '../lib/zip.js';
import { eventually } from '../lib/hook-receiver.js';
import { PNG } from '../lib/png.js';
import type { Person } from '../lib/person.js';
import type { Scenario } from '../lib/world.js';

async function importZip(who: Person, zip: Buffer, body: Record<string, unknown>): Promise<any> {
  const session = await who.must('POST', '/api/import/sessions', { filename: 'export.zip', size: zip.length, ...body });
  const upload = await who.raw('PUT', `/api/import/sessions/${session.id}/upload?offset=0`, new Uint8Array(zip), { 'content-type': 'application/octet-stream' });
  if (!upload.ok) throw new Error(`Upload failed: ${upload.status} ${await upload.text()}`);
  const plan = await who.must('POST', `/api/import/sessions/${session.id}/plan`);
  await who.must('POST', `/api/import/sessions/${session.id}/run`);
  const done = await eventually(async () => {
    const now = await who.must('GET', `/api/import/sessions/${session.id}`);
    return ['done', 'failed', 'interrupted'].includes(now.state) ? now : null;
  }, 30_000);
  return { plan, done };
}

export const importAndExport: Scenario = {
  id: 'import',
  title: 'The old notes move in, and everything can leave again',
  async run({ maya, priya, claude }, check) {
    const vault = ZipFile.build({
      'Boats/Boats.md': '# Boats\n\nAll boats. See [[Ferry Lotte]] and [the RIB](Fast%20RIB.md).\n',
      'Boats/Ferry Lotte.md': '---\ntags: [ferry]\nbuilt: 1987\n---\n# Ferry Lotte\n\n![Lotte](../img/lotte.png)\n\nBack to [[Boats]]. Seats 48.\n',
      'Boats/Fast RIB.md': '# Fast RIB\n\n- seats\n  - 12 people\n  - 2 crew\n\n| Speed | Unit |\n| --- | --- |\n| 35 | kn |\n',
      'Café Möwe.md': '# Café Möwe\n\nThe café at the pier. Links to [[Not Exported]].\n',
      '船.md': '# 船\n\n横浜の船。\n',
      '港.md': '# 港\n\n横浜の港。\n',
      'img/lotte.png': PNG,
    });
    const { plan, done } = await importZip(priya, vault, { workspace: 'fleet' });
    check.same('The import finishes', done?.state, 'done');
    check.same('Every note becomes a page', done?.created.length, 6);
    check.that('The report names the link that had nowhere to go', JSON.stringify(plan.session.report).includes('Not Exported'), plan.session.report);

    const pages = new Map<string, any>();
    for (const path of done?.created ?? []) {
      const page = await priya.page(path);
      pages.set(page.frontmatter.title, page);
    }
    const lotte = pages.get('Ferry Lotte');
    check.that('Tags come along', lotte?.frontmatter.tags.includes('ferry'), lotte?.frontmatter);
    check.that('Nested lists and tables come along', ['  - 12 people', '| 35 | kn |'].every((s) => pages.get('Fast RIB')?.content_markdown.includes(s)), pages.get('Fast RIB')?.content_markdown);
    const graph = await priya.must('GET', '/api/graph');
    const between = (a: string, b: string) => graph.edges.some((e: any) => e.source === pages.get(a)?.page_path && e.target === pages.get(b)?.page_path);
    check.that('Links between notes are links between pages', between('Boats', 'Ferry Lotte') && between('Boats', 'Fast RIB') && between('Ferry Lotte', 'Boats'), graph.edges);
    const image = /!\[[^\]]*\]\((\/api\/assets\/[^)]+)\)/.exec(lotte?.content_markdown ?? '')?.[1];
    check.that('The picture is on the page', image && (await priya.raw('GET', image)).status === 200, lotte?.content_markdown);

    const repeat = await importZip(priya, vault, { workspace: 'fleet' });
    check.same('Importing twice makes copies and overwrites nothing', repeat.done?.created.filter((p: string) => done.created.includes(p)), []);
    check.same('The copies are complete', repeat.done?.created.length, 6);

    const handed = await claude.must('import_documents', {
      workspace: 'fleet',
      folder: 'from-claude',
      dry_run: false,
      documents: [{ path: 'crew/index.md', content: '# Crew\n\nSee [Anna](anna.md).' }, { path: 'crew/anna.md', content: '# Anna\n\nSkipper.' }],
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Import my crew notes' },
    });
    check.that('An assistant can import documents it was handed', JSON.stringify(handed).includes('anna'), handed);

    // And out again.
    const res = await maya.raw('GET', '/api/export/bundle?format=zip&workspace=fleet');
    const zip = ZipFile.read(Buffer.from(await res.arrayBuffer()));
    const total = (await maya.must('GET', '/api/tree?workspace=fleet')).total_pages;
    check.same('The export has every page', Object.keys(zip).filter((f) => f.endsWith('.md') && f.includes('wiki/')).length, total);
    check.that('And the picture', Object.keys(zip).some((f) => f.endsWith('.png')), Object.keys(zip));

    const { done: roundTrip } = await importZip(maya, Buffer.from(await (await maya.raw('GET', '/api/export/bundle?format=zip&workspace=fleet')).arrayBuffer()), { workspace: 'fleet-copy' });
    check.same('An export can be imported again, complete', roundTrip?.created.length, total);
    const copy = (await maya.must('GET', '/api/graph')).nodes.find((n: any) => n.workspace === 'fleet-copy' && n.title === 'Fast RIB');
    const copied = copy && (await maya.page(copy.path)).content_markdown.trim();
    check.same('Text is the same after going out and back in', copied, pages.get('Fast RIB')?.content_markdown.trim());

    // Triage of a few loose files.
    const analysed = await priya.must('POST', '/api/import/analyze', { workspace: 'handbook', documents: [{ filename: 'Holiday policy.html', content: '<h1>Holiday policy</h1><p>28 days, and <b>never</b> in July.</p><ul><li>Ask<ul><li>Priya</li></ul></li></ul>' }] });
    check.that('A web page is turned into Markdown', /28 days, and \*\*never\*\* in July/.test(JSON.stringify(analysed)), analysed);
  },
};
