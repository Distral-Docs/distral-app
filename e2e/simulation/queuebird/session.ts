import type { Assistant, ToolResult } from '../lib/assistant.js';
import type { Checks } from '../lib/checks.js';
import { pageFiles } from '../lib/invariants.js';
import type { Queuebird } from './company.js';

interface Ending {
  /** The conversation. It explains where the facts come from, and must not end up in the docs. */
  talk: string;
  /** What the person asked the assistant to write down. */
  asked: string;
  sources?: Array<Record<string, string>>;
}

export interface NewPage extends Ending {
  page_path: string;
  title: string;
  page_type: string;
  content_markdown: string;
  properties?: Record<string, unknown>;
  relations?: Array<{ rel: string; to: string }>;
}

export interface Change extends Ending {
  /** What the assistant searches for. It is never told which page it is. */
  about: string;
  /** The page it should find. */
  page: string;
  /** Text to swap, first match only. */
  replace?: Array<[string, string]>;
  /** Text to add at the end. */
  add?: string;
  relations?: Array<{ rel: string; to: string }>;
  /** Something that happens between the assistant's reading and writing. */
  meanwhile?: () => Promise<unknown>;
}

/**
 * How coding sessions end at Queuebird: someone says "write that down", and the assistant does what
 * the skill Distral ships for it says (plugins/<tool>/skills/document-implementation): look for a page
 * about this first, change it if there is one, and only then write a new one.
 */
export class Sessions {
  constructor(
    private readonly world: Queuebird,
    private readonly check: Checks,
  ) {}

  private hear(ending: Ending) {
    this.world.said.push(...ending.talk.split('\n').map((l) => l.replace(/^\S+: /, '').trim()).filter((l) => l.length > 30));
  }

  /** Writes a page about something new. */
  async write(tool: Assistant, page: NewPage): Promise<any> {
    this.hear(page);
    const { talk: _talk, asked, ...args } = page;
    const res = await tool.call('create_page', { ...args, ...tool.because(asked) });
    this.check.that(`${tool.name} writes "${page.title}"`, res.ok, res.body);
    if (!res.ok) throw new Error(`"${page.title}" could not be written: ${JSON.stringify(res.body)}`);
    this.kept(page.title, page.content_markdown, (await tool.must('read_page', { page_path: page.page_path })).content_markdown);
    return res.body;
  }

  /** Finds the page a session was about, and changes it. */
  async change(tool: Assistant, change: Change): Promise<any> {
    this.hear(change);
    const { hits } = await tool.must('search_knowledge', { query: change.about, limit: 5 });
    const current = hits.filter((h: any) => h.status !== 'superseded').map((h: any) => h.page_path);
    this.check.that(`${tool.name} finds ${change.page} by searching for "${change.about}"`, current.slice(0, 3).includes(change.page), hits.map((h: any) => `${h.page_path} (${h.status})`));

    let read = await tool.must('read_page', { page_path: change.page });
    await change.meanwhile?.();
    let res = await this.save(tool, change, read);
    if (res.code === 'REVISION_CONFLICT') {
      read = await tool.must('read_page', { page_path: change.page });
      res = await this.save(tool, change, read);
    }
    this.check.that(`${tool.name} updates it: ${change.asked}`, res.ok, res.body);
    if (!res.ok) throw new Error(`${change.page} could not be changed: ${JSON.stringify(res.body)}`);
    this.kept(change.page, edited(change, read.content_markdown), (await tool.must('read_page', { page_path: change.page })).content_markdown);
    return res.body;
  }

  private save(tool: Assistant, change: Change, read: any): Promise<ToolResult> {
    return tool.call('update_page', {
      page_path: change.page,
      expected_revision: read.revision,
      content_markdown: edited(change, read.content_markdown),
      ...(change.sources ? { sources: change.sources } : {}),
      ...(change.relations ? { relations: change.relations } : {}),
      ...tool.because(change.asked),
    });
  }

  /** Saves a brainstorm. Distral decides where it goes unless a page is named. */
  async brainstorm(tool: Assistant, { talk, asked, ...capture }: Ending & Record<string, unknown>): Promise<any> {
    this.hear({ talk, asked });
    const { actor, authorization_basis } = tool.because(asked);
    const res = await tool.call('capture_brainstorm', { ...capture, actor, authorization_basis });
    this.check.that(`${tool.name} saves the brainstorm "${capture.topic}"`, res.ok, res.body);
    if (!res.ok) throw new Error(`"${capture.topic}" could not be saved: ${JSON.stringify(res.body)}`);
    return res.body;
  }

  /** A newer page takes over from an older one. */
  async supersede(tool: Assistant, newer: string, older: string, asked: string): Promise<void> {
    const [a, b] = [await tool.must('read_page', { page_path: newer }), await tool.must('read_page', { page_path: older })];
    const res = await tool.call('link_pages', { action: 'supersede', source_path: newer, target_path: older, expected_revision: a.revision, target_expected_revision: b.revision, decision_summary: asked, ...tool.because(asked) });
    this.check.that(`${tool.name} marks ${older} as replaced`, res.ok, res.body);
  }

  /** Code, tables and diagrams are most of what developers write. They must come back as written. */
  private kept(title: string, wrote: string, reads: string) {
    this.check.same(`"${title}" reads back exactly as written`, reads.trim(), wrote.trim());
  }

  /**
   * Someone who was not in any of these sessions asks their own assistant. It reads the first two
   * pages that haven't been replaced, as Distral tells assistants to.
   */
  async ask(tool: Assistant, question: string, answer: string, notAnymore?: string): Promise<void> {
    const { hits } = await tool.must('search_knowledge', { query: question, limit: 5 });
    const current = hits.filter((h: any) => h.status !== 'superseded').slice(0, 2);
    const texts: string[] = [];
    for (const hit of current) texts.push((await tool.must('read_page', { page_path: hit.page_path, compact: true })).content_markdown);
    const seen = { hits: hits.map((h: any) => `${h.page_path} (${h.status})`) };
    this.check.that(`${tool.name} is asked "${question}" and answers "${answer}"`, texts.some((t) => t.includes(answer)), seen);
    if (notAnymore) this.check.that(`The first page it reads no longer says "${notAnymore}"`, texts[0] && !texts[0].includes(notAnymore), seen);
    const replaced = hits.filter((h: any) => h.status === 'superseded' && !h.superseded_by);
    this.check.same('Every replaced page it saw names its replacement', replaced.map((h: any) => h.page_path), []);
    if (hits[0]?.status === 'superseded') this.check.that('A replaced page does not come before the one that replaced it', !hits.some((h: any) => h.page_path === hits[0].superseded_by), seen);
  }

  /** What people said stays in the session. Only what they decided is documentation. */
  nothingOverheard(): void {
    const wiki = pageFiles(this.world.server.repoDir).map((f) => f.body).join('\n');
    this.check.same('No conversation was copied into the docs', this.world.said.filter((line) => wiki.includes(line)), []);
  }
}

function edited(change: Change, markdown: string): string {
  let text = markdown;
  for (const [from, to] of change.replace ?? []) {
    if (!text.includes(from)) throw new Error(`${change.page} has no "${from}" to change:\n${text}`);
    text = text.replace(from, () => to);
  }
  return change.add ? `${text.trimEnd()}\n\n${change.add}\n` : text;
}
