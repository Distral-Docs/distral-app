import { matchLeadingH1, trimChar, type AuthPrincipal, type PageType } from '@distral/shared';
import type { ProposalService } from './proposal-store.js';
import {
  convertHtmlToMarkdown,
  htmlToCanonicalMarkdown,
  type HtmlConversionLosses,
} from './html-to-markdown.js';

export { htmlToCanonicalMarkdown };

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
  /** What the import couldn't bring along, in words for the person importing. */
  warnings: string[];
}

function lossWarnings(losses: HtmlConversionLosses): string[] {
  const warnings: string[] = [];
  if (losses.images > 0) {
    warnings.push(
      losses.images === 1
        ? '1 image was not imported. A note marks its place; upload it to the page after importing.'
        : `${losses.images} images were not imported. A note marks each one; upload them to the page after importing.`,
    );
  }
  if (losses.embeds > 0) {
    warnings.push(
      losses.embeds === 1
        ? '1 embed was not imported. A note marks its place.'
        : `${losses.embeds} embeds were not imported. A note marks each one.`,
    );
  }
  return warnings;
}

function slugifyTopic(input: string): string {
  return (
    trimChar(input.toLowerCase().replace(/[^a-z0-9]+/g, '-'), '-').slice(0, 64) || 'imported-doc'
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

export function inferPageType(title: string, body: string): PageType {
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

    const converted = looksHtml ? convertHtmlToMarkdown(doc.content) : null;
    const normalizedMd = converted ? converted.markdown : doc.content;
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
      warnings: converted ? lossWarnings(converted.losses) : [],
    });
  }

  return results;
}
