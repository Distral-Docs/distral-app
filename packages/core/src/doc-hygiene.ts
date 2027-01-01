import {
  DEFAULT_REVIEW_INTERVAL_DAYS,
  FUNCTION_WORDS,
  PageFrontmatterSchema,
  evaluatePageFreshness,
  normalizeSpecFilePath,
  normalizeWikiPath,
  searchTerms,
  splitWikiTarget,
  type AuthPrincipal,
  type PageFrontmatter,
} from '@distral/shared';
import type { KnowledgeService } from './knowledge-service.js';
import type { ReconciliationStore } from './reconciliation/store.js';

export interface DuplicatePair {
  page_a: string;
  title_a: string;
  page_b: string;
  title_b: string;
  similarity: number;
  reason: string;
}

export interface ContradictionFinding {
  kind: 'scalar_mismatch' | 'reconciliation_conflict';
  key: string;
  pages: Array<{ page_path: string; title: string; value: string }>;
  conflict_id?: string;
}

export interface DocHygieneReport {
  workspace: string | null;
  checked_at: string;
  pages_scanned: number;
  near_duplicates: DuplicatePair[];
  contradictions: ContradictionFinding[];
  broken_links: Array<{ source_path: string; target: string }>;
  missing_specs: Array<{ page_path: string; spec_source: string }>;
  stale_pages: Array<{ page_path: string; title: string; state: string; days_remaining: number | null }>;
}

function titleStems(title: string): Set<string> {
  const { words, fragments } = searchTerms(title);
  const out = new Set<string>();
  for (const w of words) {
    if (w.length < 3 || FUNCTION_WORDS.has(w)) continue;
    out.add(w.length > 5 ? w.slice(0, 5) : w);
  }
  for (const f of fragments) out.add(f);
  return out;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const v of a) if (b.has(v)) inter += 1;
  return inter / (a.size + b.size - inter);
}

const SCALAR_SETTING_RE =
  /\b([A-Z][A-Z0-9_]{3,40}|session[_\s]ttl|rate[_\s]limit|review[_\s]interval|timeout)\s*(?:=|:|is)\s*`?(\d+(?:\.\d+)?\s*(?:ms|s|sec|seconds|m|min|minutes|h|hours|d|days|req\/s|rpm|mb|gb)?)`?/gi;

/**
 * Deterministic workspace documentation hygiene sweep:
 * - Near-duplicate active pages (without `supersedes`/`part_of` relation)
 * - Cross-page numeric/config scalar contradictions + open reconciliation conflicts
 * - Broken wikilinks & missing `spec_source` references
 * - Stale/expired verifications
 */
export async function runDocHygieneSweep(params: {
  knowledge: KnowledgeService;
  reconciliation?: ReconciliationStore;
  principal: AuthPrincipal;
  workspace?: string;
}): Promise<DocHygieneReport> {
  const { knowledge, reconciliation, principal, workspace } = params;
  knowledge.policy.assertScope(principal, 'knowledge:read');
  if (workspace) knowledge.policy.assertWorkspaceAccess(principal, workspace);

  const policy = await knowledge.policy.loadWorkspacePolicy();
  const interval = policy.default_review_interval_days ?? DEFAULT_REVIEW_INTERVAL_DAYS;
  const rows = knowledge.index
    .listIndexedPagesWithFrontmatter(principal.workspaces)
    .filter((r) => !workspace || r.workspace === workspace);

  const knownPaths = new Set(rows.map((r) => r.path));
  const knownIds = new Set(rows.map((r) => r.page_id));
  const activePages: Array<{
    path: string;
    title: string;
    workspace: string;
    fm: PageFrontmatter;
    body: string;
    stems: Set<string>;
  }> = [];

  const stale_pages: DocHygieneReport['stale_pages'] = [];
  const missing_specs: DocHygieneReport['missing_specs'] = [];
  const broken_links: DocHygieneReport['broken_links'] = [];

  for (const r of rows) {
    const parsed = PageFrontmatterSchema.safeParse(JSON.parse(r.frontmatter_json));
    if (!parsed.success) continue;
    const fm = parsed.data;
    const freshness = evaluatePageFreshness(fm, interval);
    if (freshness.state === 'stale' || freshness.state === 'due_soon') {
      stale_pages.push({
        page_path: r.path,
        title: fm.title,
        state: freshness.state,
        days_remaining: freshness.days_remaining,
      });
    }
    if (fm.status !== 'active' || fm.superseded_by) continue;
    const stored = await knowledge.store.readPageFile(r.path).catch(() => null);
    if (!stored) continue;

    if (fm.dev_docs?.spec_source) {
      let ok = false;
      try {
        const norm = normalizeSpecFilePath(fm.dev_docs.spec_source);
        await knowledge.store.readSpecFile(norm);
        ok = true;
      } catch {
        ok = false;
      }
      if (!ok) {
        missing_specs.push({ page_path: r.path, spec_source: fm.dev_docs.spec_source });
      }
    }

    for (const link of knowledge.index.getOutgoingLinks(r.path)) {
      if (link.link_type !== 'wikilink') continue;
      const pagePart = splitWikiTarget(link.target_path).page.trim();
      if (!pagePart || pagePart.startsWith('dst_') && knownIds.has(pagePart)) continue;
      try {
        const norm = normalizeWikiPath(pagePart);
        if (!knownPaths.has(norm) && !knowledge.index.findPage(pagePart)) {
          broken_links.push({ source_path: r.path, target: link.target_path });
        }
      } catch {
        broken_links.push({ source_path: r.path, target: link.target_path });
      }
    }

    activePages.push({
      path: r.path,
      title: fm.title,
      workspace: r.workspace,
      fm,
      body: stored.body,
      stems: titleStems(fm.title),
    });
  }

  // 1. Near-duplicate active pages in the same workspace.
  const near_duplicates: DuplicatePair[] = [];
  for (let i = 0; i < activePages.length; i += 1) {
    for (let j = i + 1; j < activePages.length; j += 1) {
      const a = activePages[i]!;
      const b = activePages[j]!;
      if (a.workspace !== b.workspace) continue;
      const relatedAlready =
        a.fm.supersedes.includes(b.path) ||
        b.fm.supersedes.includes(a.path) ||
        a.fm.relations.some((e) => (e.rel === 'part_of' || e.rel === 'supersedes_adr') && (e.to === b.path || e.to === b.fm.id)) ||
        b.fm.relations.some((e) => (e.rel === 'part_of' || e.rel === 'supersedes_adr') && (e.to === a.path || e.to === a.fm.id));
      if (relatedAlready) continue;
      const sim = jaccard(a.stems, b.stems);
      if (sim >= 0.6) {
        near_duplicates.push({
          page_a: a.path,
          title_a: a.title,
          page_b: b.path,
          title_b: b.title,
          similarity: Number(sim.toFixed(2)),
          reason: 'high_title_overlap',
        });
      }
    }
  }

  // 2. Cross-page scalar/config contradictions.
  const scalarsByKey = new Map<string, Array<{ page_path: string; title: string; value: string }>>();
  for (const p of activePages) {
    SCALAR_SETTING_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = SCALAR_SETTING_RE.exec(p.body)) !== null) {
      const key = match[1]!.toLowerCase().replace(/\s+/g, '_');
      const value = match[2]!.toLowerCase().replace(/\s+/g, '');
      const list = scalarsByKey.get(key) ?? [];
      if (!list.some((item) => item.page_path === p.path)) {
        list.push({ page_path: p.path, title: p.title, value });
      }
      scalarsByKey.set(key, list);
    }
  }
  const contradictions: ContradictionFinding[] = [];
  for (const [key, entries] of scalarsByKey) {
    const distinct = new Set(entries.map((e) => e.value));
    if (entries.length >= 2 && distinct.size >= 2) {
      contradictions.push({ kind: 'scalar_mismatch', key, pages: entries });
    }
  }

  // Include open reconciliation conflicts if available.
  if (reconciliation) {
    const targetWorkspaces = workspace
      ? [workspace]
      : [...new Set(activePages.map((p) => p.workspace))];
    for (const ws of targetWorkspaces) {
      try {
        const open = reconciliation.listConflicts({
          allowedWorkspaces: principal.workspaces,
          workspace: ws,
          status: 'open',
          limit: 25,
        });
        for (const c of open) {
          contradictions.push({
            kind: 'reconciliation_conflict',
            key: c.conflict_kind,
            conflict_id: c.id,
            pages: [],
          });
        }
      } catch {
        // Ignore if workspace has no reconciliation rows
      }
    }
  }

  return {
    workspace: workspace ?? null,
    checked_at: new Date().toISOString(),
    pages_scanned: activePages.length,
    near_duplicates: near_duplicates.slice(0, 50),
    contradictions: contradictions.slice(0, 50),
    broken_links: broken_links.slice(0, 100),
    missing_specs,
    stale_pages,
  };
}
