import { flattenTree } from '../lib/invariants.js';
import type { Scenario, World } from '../lib/world.js';

/** Mulberry32: the same seed gives the same month. */
export function randomFrom(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (max: number) => Math.floor(next() * max),
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!,
  };
}

const TITLES = ['Harbour map', 'Ticket prices', 'Año nuevo', 'Überfahrt', 'Лодки', '船の予定', 'Q&A: "life vests"', 'C++ | Rust?', 'Tide tables', '100% refunds', "Captain's log", 'emoji ⛵ day', 'a/b tests', 'naïve résumé'];
const SENTENCES = [
  'Boats leave at nine.',
  '- one\n- two\n  - nested',
  '1. first\n2. second',
  '```ts\nconst seats = 48; // [[not/a-link]]\n```',
  '> Captains say "maybe".',
  '| a | b |\n| --- | --- |\n| 1 \\| 2 | 3 |',
  'Ends with a backslash \\',
  '---\n\nAfter a rule.',
  'title: not frontmatter',
  '<!-- a comment -->',
  'Ünïcödé и кириллица 日本語 ⛵️',
  '**Bold**, _slanted_, `code` and <b>html</b>.',
];

interface Known {
  title: string;
  body: string;
}

export const busyMonth: Scenario = {
  id: 'month',
  title: 'A busy month: hundreds of small changes, checked against a model',
  async run(world: World, check) {
    const { claude, chatgpt, claudeCode, priya, tomas, seed } = world;
    const random = randomFrom(seed);
    const assistants = [claude, chatgpt, claudeCode];
    const people = [priya, tomas];
    /** What the wiki's `log` workspace should hold. */
    const live = new Map<string, Known>();
    const trash = new Map<string, Known & { path: string }>();
    const problems: string[] = [];
    const counts: Record<string, number> = {};
    let named = 0;

    const slug = (title: string) => title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
    const newPath = () => {
      const folder = random.pick(['', 'a/', 'a/b/', 'boats/']);
      // Often a name that was used before: names come back in real life.
      const suffix = random.int(3) === 0 ? '' : `-${(named += 1)}`;
      return `wiki/log/${folder}${slug(random.pick(TITLES))}${suffix}.md`;
    };
    const text = () => {
      const parts = Array.from({ length: 1 + random.int(4) }, () => random.pick(SENTENCES));
      if (live.size > 0 && random.int(2) === 0) parts.push(`See [[${random.pick([...live.keys()])}]].`);
      return parts.join('\n\n');
    };
    const follow = (from: string, to: string) => {
      for (const page of live.values()) page.body = page.body.replaceAll(`[[${from}]]`, `[[${to}]]`);
    };

    const steps: Record<string, () => Promise<void>> = {
      async create() {
        const path = newPath();
        const page = { title: random.pick(TITLES), body: text() };
        const by = random.pick(assistants);
        const res = await by.call('create_page', { page_path: path, title: page.title, content_markdown: page.body, ...by.because('Write this page') });
        if (live.has(path)) {
          if (res.code !== 'REVISION_CONFLICT') problems.push(`create over ${path}: ${JSON.stringify(res.body)}`);
        } else if (res.ok) {
          live.set(path, page);
          world.expectedBrokenLinks.delete(path);
        } else problems.push(`create ${path}: ${JSON.stringify(res.body)}`);
      },
      async edit() {
        const path = random.pick([...live.keys()]);
        const body = text();
        await random.pick(people).edit(path, () => body);
        live.get(path)!.body = body;
      },
      async retitle() {
        const path = random.pick([...live.keys()]);
        const title = random.pick(TITLES);
        if (title === live.get(path)!.title) return;
        const page = await priya.page(path);
        await priya.must('POST', '/api/page/move', { page_path: path, title, expected_revision: page.revision });
        live.get(path)!.title = title;
      },
      async move() {
        const from = random.pick([...live.keys()]);
        const to = newPath();
        const by = random.pick(assistants);
        const page = await by.must('read_page', { page_path: from });
        const res = await by.call('move_page', { page_path: from, new_path: to, expected_revision: page.revision, ...by.because('Tidy up the log') });
        if (live.has(to)) {
          if (res.ok) problems.push(`move ${from} → ${to} overwrote a page`);
        } else if (res.ok) {
          live.set(to, live.get(from)!);
          live.delete(from);
          follow(from, to);
          world.expectedBrokenLinks.delete(to);
        } else problems.push(`move ${from} → ${to}: ${JSON.stringify(res.body)}`);
      },
      async remove() {
        const path = random.pick([...live.keys()]);
        const page = await claude.must('read_page', { page_path: path });
        const res = await claude.must('delete_page', { page_path: path, expected_revision: page.revision, ...claude.because('Delete this page') });
        trash.set(res.trash_path, { ...live.get(path)!, path });
        live.delete(path);
        world.expectedBrokenLinks.add(path);
      },
      async restore() {
        if (trash.size === 0) return;
        const [trashPath, page] = random.pick([...trash.entries()]);
        const taken = live.has(page.path);
        const target = taken ? newPath() : page.path;
        if (live.has(target)) return;
        const res = await claude.call('restore_page', { trash_path: trashPath, ...(taken ? { restore_to: target } : {}), ...claude.because('Bring this page back') });
        if (!res.ok) return void problems.push(`restore ${page.path}${taken ? ` to ${target}` : ''}: ${JSON.stringify(res.body)}`);
        trash.delete(trashPath);
        live.set(target, { title: page.title, body: page.body });
        world.expectedBrokenLinks.delete(target);
        // Its own links may name pages that moved or went while it was in the trash.
        for (const [, link] of page.body.matchAll(/\[\[(wiki\/log\/[^\]]+)\]\]/g)) if (!live.has(link!)) world.expectedBrokenLinks.add(link!);
      },
      async race() {
        // Everyone saves from the same version at the same moment.
        const path = random.pick([...live.keys()]);
        const { revision } = await claude.must('read_page', { page_path: path });
        const results = await Promise.all(
          assistants.map((by, i) => by.call('update_page', { page_path: path, expected_revision: revision, content_markdown: `Written by ${i}.`, ...by.because('Save my version') })),
        );
        const winners = results.flatMap((r, i) => (r.ok ? [i] : []));
        if (winners.length !== 1) problems.push(`${winners.length} of 3 simultaneous saves of ${path} went in`);
        else live.get(path)!.body = `Written by ${winners[0]}.`;
      },
    };

    const order = ['create', 'create', 'create', 'edit', 'edit', 'edit', 'move', 'move', 'retitle', 'remove', 'restore', 'race'] as const;
    for (let i = 0; i < 8; i += 1) await steps.create!();
    for (let i = 0; i < 160; i += 1) {
      const step = live.size < 5 ? 'create' : random.pick(order);
      counts[step] = (counts[step] ?? 0) + 1;
      await steps[step]!().catch((err: Error) => problems.push(`${step}: ${err.message}`));
    }
    check.same(`No change was wrongly refused or accepted (seed ${seed}: ${JSON.stringify(counts)})`, problems, []);

    const listed = flattenTree((await priya.must('GET', '/api/tree?workspace=log')).pages);
    check.same('The wiki holds the pages it should', listed.map((p) => p.path).sort(), [...live.keys()].sort());
    const different: string[] = [];
    for (const [path, page] of live) {
      const saved = await priya.call('GET', `/api/page?path=${encodeURIComponent(path)}`);
      if (saved.body.content_markdown?.trimEnd() !== page.body.trimEnd()) different.push(`${path}\n--- expected\n${page.body}\n--- got\n${saved.body.content_markdown}`);
      else if (saved.body.frontmatter.title !== page.title) different.push(`${path}: title "${saved.body.frontmatter.title}", expected "${page.title}"`);
    }
    check.same('Every page says exactly what was last written', different, []);
  },
};
