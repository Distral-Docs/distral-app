import { matchLeadingH1, type AuthPrincipal, type PageType } from '@distral/shared';
import type { ProposalService } from './proposal-store.js';

export type TriageBucket = 'active_canon' | 'synthesize' | 'zombie';

export interface ImportDocumentInput {
  filename: string;
  content: string;
  format?: 'auto' | 'markdown' | 'html';
}

export interface AnalyzedImportItem {
  id: string;
  filename: string;
  title: string;
  suggested_path: string;
  suggested_action: TriageBucket;
  recommended_page_type: PageType;
  tags: string[];
  word_count: number;
  reason: string;
  overlap_target_path: string | null;
  overlap_target_title: string | null;
  overlap_score: number;
  markdown: string;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number.parseInt(code, 10)))
    // Last, so `&amp;lt;` becomes the text `&lt;` and not `<`.
    .replace(/&amp;/gi, '&');
}

function stripHtmlTags(input: string): string {
  return input
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Turns inline HTML into Markdown. Entities stay encoded until `decode` is set,
 * which happens once, on the whole document: decoding at every step would turn
 * `&amp;lt;` into `<`, and decoded code would then lose its `<tags>` to the
 * next tag strip.
 */
function convertInlineHtml(html: string, decode = false): string {
  let out = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t, inner) => `**${stripHtmlTags(inner)}**`)
    .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t, inner) => `*${stripHtmlTags(inner)}*`)
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner) => `\`${inner.replace(/<[^>]+>/g, '').trim()}\``)
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href, text) => {
      const label = stripHtmlTags(text) || href;
      return `[${label}](${href})`;
    });
  out = out.replace(/<[^>]+>/g, '');
  return (decode ? decodeHtmlEntities(out) : out).replace(/[ \t]+\n/g, '\n').trim();
}

function convertHtmlTable(tableHtml: string): string {
  const rows: string[][] = [];
  const rowMatches = tableHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi);
  for (const rm of rowMatches) {
    const cells: string[] = [];
    for (const cm of rm[1]!.matchAll(/<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
      cells.push(convertInlineHtml(cm[2]!).replace(/[\\|]/g, '\\$&').replace(/\s+/g, ' '));
    }
    if (cells.length > 0) rows.push(cells);
  }
  if (rows.length === 0) return '';
  const colCount = Math.max(...rows.map((r) => r.length));
  const normalizeRow = (r: string[]) =>
    `| ${Array.from({ length: colCount }, (_, i) => r[i] ?? '').join(' | ')} |`;

  const header = normalizeRow(rows[0]!);
  const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
  const body = rows.slice(1).map(normalizeRow);
  return `\n\n${[header, sep, ...body].join('\n')}\n\n`;
}

/**
 * Deterministic Confluence / Notion HTML export to clean GFM Markdown converter.
 */
export function htmlToCanonicalMarkdown(html: string): string {
  // Repeated until nothing changes, so removing one block can't join the text
  // around it into a new `<script>` or comment.
  let out = html;
  let previous: string;
  do {
    previous = out;
    out = out.replace(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi, '');
    out = out.replace(/<style\b[^>]*>[\s\S]*?<\/style\b[^>]*>/gi, '');
    out = out.replace(/<(nav|header|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
    out = out.replace(/<!--[\s\S]*?-->/g, '');
  } while (out !== previous);

  // Preformatted code blocks first
  out = out.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner) => {
    const code = inner.replace(/<[^>]+>/g, '').trim();
    return `\n\n\`\`\`\n${code}\n\`\`\`\n\n`;
  });

  // Tables
  out = out.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (m) => convertHtmlTable(m));

  // Headings
  out = out.replace(/<h([1-4])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, lvl, inner) => {
    const hashes = '#'.repeat(Number.parseInt(lvl, 10));
    return `\n\n${hashes} ${convertInlineHtml(inner)}\n\n`;
  });

  // Blockquotes
  out = out.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner) => {
    const text = convertInlineHtml(inner)
      .split(/\r?\n/)
      .map((l) => `> ${l}`)
      .join('\n');
    return `\n\n${text}\n\n`;
  });

  // Ordered lists
  out = out.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (_m, inner) => {
    const items: string[] = [];
    let idx = 1;
    for (const li of inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
      items.push(`${idx}. ${convertInlineHtml(li[1]!)}`);
      idx += 1;
    }
    return items.length > 0 ? `\n\n${items.join('\n')}\n\n` : '';
  });

  // Unordered lists (and Confluence task lists)
  out = out.replace(/<ul\b[^>]*>([\s\S]*?)<\/ul>/gi, (_m, inner) => {
    const items: string[] = [];
    for (const li of inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
      const checked = /data-task-state=["']complete["']|checked/i.test(li[0]!)
        ? '[x] '
        : /task-list/i.test(inner)
          ? '[ ] '
          : '';
      items.push(`- ${checked}${convertInlineHtml(li[1]!)}`);
    }
    return items.length > 0 ? `\n\n${items.join('\n')}\n\n` : '';
  });

  // Paragraphs and horizontal rules
  out = out.replace(/<hr\s*\/?>/gi, '\n\n---\n\n');
  out = out.replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, (_m, inner) => {
    const txt = convertInlineHtml(inner);
    return txt ? `\n\n${txt}\n\n` : '\n';
  });

  // Clean remaining wrappers (`div`, `span`, `section`, etc.)
  out = convertInlineHtml(out, true);

  return out
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function slugifyTopic(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'imported-doc'
  );
}

function tokenizeWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3),
  );
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const w of a) {
    if (b.has(w)) shared += 1;
  }
  return shared / (a.size + b.size - shared);
}

function stripFrontmatterAndExtractTitle(
  rawMd: string,
  filename: string,
): { title: string; body: string } {
  let body = rawMd.trim();
  let fmTitle: string | undefined;

  if (body.startsWith('---\n') || body.startsWith('---\r\n')) {
    const endIdx = body.indexOf('\n---', 3);
    if (endIdx !== -1) {
      const yamlBlock = body.slice(4, endIdx);
      const titleMatch = yamlBlock.match(/^title:\s*["']?(.+?)["']?\s*$/m);
      if (titleMatch) fmTitle = titleMatch[1]!.trim();
      body = body.slice(endIdx + 4).trim();
    }
  }

  const h1Match = matchLeadingH1(body, { manyNewlines: false });
  const headingTitle = h1Match?.title.trim();
  const cleanBody = h1Match ? body.slice(h1Match.end).trim() : body;

  const fallbackName = filename
    .replace(/\.(md|markdown|html|htm|txt)$/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());

  return {
    title: fmTitle || headingTitle || fallbackName || 'Imported Document',
    body: cleanBody || rawMd.trim(),
  };
}

function inferPageType(title: string, body: string): PageType {
  const sample = `${title}\n${body.slice(0, 400)}`.toLowerCase();
  if (/\b(runbook|playbook|incident|outage|on-call)\b/.test(sample)) return 'runbook';
  if (/\b(adr|decision|trade-off|chosen over|superseded)\b/.test(sample)) return 'decision';
  if (/\b(architecture|diagram|topology|system design|control plane)\b/.test(sample)) {
    return 'architecture';
  }
  if (/\b(spec|rfc|protocol|contract|schema)\b/.test(sample)) return 'spec';
  if (/\b(guide|howto|walkthrough|onboarding|setup)\b/.test(sample)) return 'guide';
  if (/\b(api|reference|endpoint|cli)\b/.test(sample)) return 'reference';
  return 'note';
}

function detectExplicitDeprecation(title: string, body: string): string | null {
  const headSample = `${title}\n${body.slice(0, 260)}`.toLowerCase();
  if (/\b(deprecated|obsolete|do not use|decommissioned|legacy draft|archived)\b/.test(headSample)) {
    return 'Marked deprecated or obsolete';
  }
  return null;
}

function detectStubReason(body: string, wordCount: number): string | null {
  if (wordCount < 10) {
    return `Thin stub (${wordCount} words)`;
  }
  if (/^(todo|tbd|wip|placeholder)\b/i.test(body.trim()) && wordCount < 25) {
    return 'Unfinished placeholder draft';
  }
  return null;
}

export async function analyzeImportDocuments(deps: {
  proposals: ProposalService;
  principal: AuthPrincipal;
  workspace: string;
  documents: ImportDocumentInput[];
}): Promise<AnalyzedImportItem[]> {
  const workspace = deps.workspace.trim() || 'default';
  const results: AnalyzedImportItem[] = [];
  const seenBatchTokens: Array<{ path: string; title: string; tokens: Set<string> }> = [];

  for (let idx = 0; idx < deps.documents.length; idx++) {
    const doc = deps.documents[idx]!;
    const looksHtml =
      doc.format === 'html' ||
      (doc.format !== 'markdown' &&
        (/\.html?$/i.test(doc.filename) || /<(html|body|p|h[1-4]|table|div)\b/i.test(doc.content)));

    const normalizedMd = looksHtml ? htmlToCanonicalMarkdown(doc.content) : doc.content;
    const { title, body } = stripFrontmatterAndExtractTitle(normalizedMd, doc.filename);
    const words = body.trim().split(/\s+/).filter(Boolean);
    const wordCount = words.length;
    const pageType = inferPageType(title, body);
    const defaultPath = `wiki/${workspace}/${slugifyTopic(title)}.md`;

    const explicitDeprecated = detectExplicitDeprecation(title, body);
    const stubReason = detectStubReason(body, wordCount);
    const routing = await deps.proposals.suggestRoute(deps.principal, {
      topic: title,
      summary: body.slice(0, 320),
      workspace,
      limit: 3,
    });

    const topCandidate = routing.candidates[0];
    const currentTokens = tokenizeWords(`${title} ${body.slice(0, 500)}`);

    // Also check overlap against earlier docs in the same batch
    let batchOverlap: { path: string; title: string; score: number } | null = null;
    for (const prev of seenBatchTokens) {
      const sim = jaccardSimilarity(currentTokens, prev.tokens);
      if (sim >= 0.45 && (!batchOverlap || sim > batchOverlap.score)) {
        batchOverlap = { path: prev.path, title: prev.title, score: sim };
      }
    }

    let bucket: TriageBucket = 'active_canon';
    let suggestedPath = defaultPath;
    let reason = 'Clean, standalone document ready for Active Canon';
    let overlapTargetPath: string | null = null;
    let overlapTargetTitle: string | null = null;
    let overlapScore = 0;

    if (explicitDeprecated) {
      bucket = 'zombie';
      reason = explicitDeprecated;
    } else if (
      topCandidate &&
      (routing.recommended_action === 'update_existing' ||
        (topCandidate.score >= 0.45 &&
          topCandidate.match_reasons.some(
            (r) => r.startsWith('title_overlap') || r.startsWith('tag_overlap'),
          )))
    ) {
      bucket = 'synthesize';
      suggestedPath = topCandidate.page_path;
      overlapTargetPath = topCandidate.page_path;
      overlapTargetTitle = topCandidate.title;
      overlapScore = Number(topCandidate.score.toFixed(2));
      reason = `Overlaps "${topCandidate.title}" (${Math.round(overlapScore * 100)}% match) — queue synthesis proposal`;
    } else if (batchOverlap) {
      bucket = 'synthesize';
      suggestedPath = batchOverlap.path;
      overlapTargetPath = batchOverlap.path;
      overlapTargetTitle = batchOverlap.title;
      overlapScore = Number(batchOverlap.score.toFixed(2));
      reason = `Duplicates earlier import "${batchOverlap.title}" (${Math.round(overlapScore * 100)}% match)`;
    } else if (stubReason) {
      bucket = 'zombie';
      reason = stubReason;
    }

    seenBatchTokens.push({ path: suggestedPath, title, tokens: currentTokens });

    results.push({
      id: `imp_${idx + 1}`,
      filename: doc.filename,
      title,
      suggested_path: suggestedPath,
      suggested_action: bucket,
      recommended_page_type: pageType,
      tags: ['imported', pageType],
      word_count: wordCount,
      reason,
      overlap_target_path: overlapTargetPath,
      overlap_target_title: overlapTargetTitle,
      overlap_score: overlapScore,
      markdown: body,
    });
  }

  return results;
}
