import { blockPage, type ExtensionEvent } from '@distral/extension-sdk';

/**
 * What the two issue tracker examples share: finding issue keys and open tasks in a page, and
 * the card that shows one issue.
 */

/**
 * Keys such as ENG-42 from the teams or projects given. Only those, because UTF-8, SHA-256 and
 * ISO-27001 are written the same way.
 */
export function issueKeys(markdown: string, prefixes: readonly string[]): string[] {
  const wanted = new Set(prefixes.map((p) => p.trim().toUpperCase()).filter(Boolean));
  const found = markdown.matchAll(/(?<![\w-])([A-Z][A-Z0-9_]{1,20})-([1-9]\d{0,6})(?![\w-])/g);
  return [...new Set([...found].filter((m) => wanted.has(m[1]!)).map((m) => m[0]))];
}

/** Text of the unchecked tasks in a page. */
export function openTasks(markdown: string): string[] {
  return markdown.split(/\r?\n/).flatMap((line) => line.match(/^\s*[-*] \[ \] (.+)$/)?.[1]?.trim() || []);
}

export function pageUrl(distralUrl: string, pagePath: string): string {
  const base = distralUrl.endsWith('/') ? distralUrl.slice(0, -1) : distralUrl;
  return `${base}/?page=${encodeURIComponent(pagePath)}`;
}

/** The issue tracker says there is no such issue: nothing to retry. */
export class NoSuchIssue extends Error {}

/**
 * Links a saved page to each issue it names. One issue that isn't there doesn't stop the others.
 * Anything else that fails is thrown at the end, so Distral sends the event again; linking twice
 * must therefore change nothing.
 */
export async function linkIssues(
  event: ExtensionEvent,
  prefixes: readonly string[],
  link: (key: string, page: { url: string; title: string; id: string }) => Promise<void>,
): Promise<void> {
  const { page_path: path, page_id: id, title, markdown } = event.data;
  if (!path || !markdown || !event.distral_url) return;
  const page = { url: pageUrl(event.distral_url, path), title: title ?? path, id: id ?? path };
  const failed: string[] = [];
  for (const key of issueKeys(markdown, prefixes).slice(0, 20)) {
    try {
      await link(key, page);
    } catch (err) {
      if (!(err instanceof NoSuchIssue)) failed.push(`${key}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (failed.length) throw new Error(failed.join('; '));
}

/** Creates an issue for each open task, and says which ones made it if one fails. */
export async function createFromTasks(markdown: string, create: (task: string) => Promise<string>): Promise<string> {
  const tasks = openTasks(markdown);
  if (!tasks.length) return 'The page has no unchecked tasks.';
  const made: string[] = [];
  for (const task of tasks.slice(0, 20)) {
    try {
      made.push(`${await create(task)}: ${task}`);
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      throw new Error(`Stopped at "${task}" (${why}). ${made.length ? `Created before that:\n${made.join('\n')}` : 'Nothing was created.'}`);
    }
  }
  const left = tasks.length - made.length;
  return `Created ${made.length}:\n${made.join('\n')}${left ? `\n${left} more on the page were not created; run it again after checking these off.` : ''}`;
}

/** A card for one issue, drawn from the JSON or `name: value` lines in the block. It calls nothing. */
export function issueCard(title: string): string {
  return blockPage({
    title,
    style: `
      body { margin: 0; padding: 12px 14px; font: 13px system-ui, sans-serif; color: #18181b; background: #fff; }
      body.dark { color: #f4f4f5; background: #18181b; }
      #key { font-weight: 600; margin-right: 8px; }
      #status { opacity: 0.7; }
      #summary { margin-top: 4px; }
    `,
    body: '<div><span id="key"></span><span id="status"></span></div><div id="summary"></div>',
    script: `
      function parse(source) {
        try { return JSON.parse(source) || {}; } catch {}
        const out = {};
        for (const line of source.split('\\n')) {
          const at = line.indexOf(':');
          if (at > 0) out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
        }
        return out;
      }
      distral.onInit((m) => {
        document.body.className = m.theme;
        const issue = parse(m.source);
        for (const name of ['key', 'status', 'summary']) document.getElementById(name).textContent = issue[name] || '';
        distral.resize(document.body.scrollHeight);
      });
      distral.onTheme((t) => { document.body.className = t; });
    `,
  });
}
