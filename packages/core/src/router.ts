import { FUNCTION_WORDS, isUnspacedTerm, searchTerms, slugifyTitle } from '@distral/shared';
import type { AuthPrincipal, RoutingCandidate, RoutingSuggestion } from '@distral/shared';
import type { GitKnowledgeStore } from './git-store.js';
import type { PolicyEngine } from './policy.js';
import type { SearchIndex } from './search-index.js';

export interface RouteSuggestInput {
  topic: string;
  summary?: string;
  tags?: string[];
  workspace?: string;
  zone?: 'wiki' | 'docs';
  limit?: number;
}

function slugifyPathSegment(input: string): string {
  return slugifyTitle(input) || 'untitled-note';
}

/** Function words, and the verbs people use for any change to any page. */
const STOPWORDS = new Set([
  ...FUNCTION_WORDS,
  ...(
    'add added adds ask asked change changed changes get gets go goes keep like make move moves new same ' +
    'set sets show shows told update updated updates use used uses using via want wants'
  ).split(' '),
]);

/**
 * Truncation stemmer: plural "s" off, then the first five letters. Cheap, needs
 * no dictionary, and matches "expiry"/"expiring"/"expires" or "remind"/"reminder",
 * which is what agents' paraphrases need.
 */
function stem(word: string): string {
  if (isUnspacedTerm(word)) return word;
  let w = word;
  if (w.length > 4 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`;
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) w = w.slice(0, -1);
  return w.length > 5 ? w.slice(0, 5) : w;
}

/**
 * Content words of a text, lowercased, without stopwords or bare numbers. Text in
 * scripts without spaces counts by pairs of characters; pairs of hiragana alone
 * are mostly grammar, so they are left out like stopwords.
 */
function contentWords(text: string): string[] {
  const { words, fragments } = searchTerms(text.replaceAll('_', ' '));
  return [
    ...words
      .map((w) => w.normalize('NFD').replace(/([a-z])\p{M}+/gu, '$1').normalize('NFC'))
      .filter((w) => w.length >= 2 && !STOPWORDS.has(w) && !/^\d+$/.test(w)),
    ...fragments.filter((f) => !/^\p{Script=Hiragana}+$/u.test(f)),
  ];
}

function stems(text: string): Set<string> {
  return new Set(contentWords(text).map(stem));
}

/** Routing thresholds on the absolute relevance score (0 to 1). */
export const ROUTE_UPDATE_THRESHOLD = 0.5;
export const ROUTE_REVIEW_THRESHOLD = 0.3;
/** When the best two pages are this close, ask for review instead of picking one. */
const AMBIGUOUS_MARGIN = 0.05;

export class TopicRouter {
  private readonly store: GitKnowledgeStore;
  private readonly index: SearchIndex;
  private readonly policy: PolicyEngine;

  constructor(deps: {
    store: GitKnowledgeStore;
    index: SearchIndex;
    policy: PolicyEngine;
  }) {
    this.store = deps.store;
    this.index = deps.index;
    this.policy = deps.policy;
  }

  /**
   * Deterministic, zero-LLM topic routing over canonical committed pages.
   */
  async suggest(principal: AuthPrincipal, input: RouteSuggestInput): Promise<RoutingSuggestion> {
    this.policy.assertScope(principal, 'knowledge:read');
    const wsPolicy = await this.policy.loadWorkspacePolicy();
    const workspace =
      input.workspace ??
      (principal.workspaces.includes('*')
        ? wsPolicy.default_workspace
        : (principal.workspaces[0] ?? wsPolicy.default_workspace));

    this.policy.assertWorkspaceAccess(principal, workspace);

    // Topic words first, so they survive the search's term budget.
    const topicWords = contentWords([input.topic, ...(input.tags ?? [])].join(' '));
    const summaryWords = contentWords(input.summary ?? '');
    const queryWords = [...new Set([...topicWords, ...summaryWords])];
    const limit = Math.min(Math.max(input.limit ?? 5, 1), 10);

    const zone = input.zone ?? 'wiki';
    const searchHits =
      queryWords.length > 0
        ? await this.index.search({
            query: queryWords.join(' '),
            limit: 12,
            allowedWorkspaces: principal.workspaces,
            workspace: input.workspace,
            zone: input.zone,
            includeRaw: false,
          })
        : [];
    const cosineScores =
      this.index.pageCosineScores && searchHits.length > 0
        ? await this.index
            .pageCosineScores(
              [input.topic, input.summary ?? ''].filter(Boolean).join(' '),
              searchHits.map((h) => h.page_path),
            )
            .catch(() => new Map<string, number>())
        : new Map<string, number>();

    // Weight each query word by how rare it is across the wiki (IDF), and topic
    // words double, so a page that matches the distinctive words of the request
    // scores high and a page that only shares common words scores low. Words the
    // wiki has never seen weigh the most, which is what makes a new topic read as new.
    const { totalPages, df } = this.index.pageFrequencies(queryWords, principal.workspaces);
    const n = Math.max(totalPages, 1);
    const topicStems = new Set(topicWords.map(stem));
    const weights = new Map<string, number>();
    for (const word of queryWords) {
      const key = stem(word);
      const idf = Math.log(1 + n / ((df.get(word) ?? 0) + 0.5));
      const weight = idf * (topicStems.has(key) ? 2 : 1);
      weights.set(key, Math.max(weights.get(key) ?? 0, weight));
    }
    const totalWeight = [...weights.values()].reduce((sum, w) => sum + w, 0);
    const topicWeight = [...topicStems].reduce((sum, k) => sum + (weights.get(k) ?? 0), 0);
    const inputTags = new Set((input.tags ?? []).map((t) => t.toLowerCase()));

    const candidates: RoutingCandidate[] = [];
    for (const hit of searchHits) {
      if (hit.page_path === 'wiki/index.md') continue;
      let stored;
      try {
        stored = await this.store.readPageFile(hit.page_path);
      } catch {
        continue;
      }

      const reasons: string[] = ['bm25_match'];
      const headings = stored.body
        .split('\n')
        .filter((l) => /^#{1,6}\s/.test(l))
        .join(' ');
      const labelStems = stems(`${stored.frontmatter.title} ${stored.frontmatter.tags.join(' ')} ${headings}`);
      const pageStems = new Set([...labelStems, ...stems(stored.body)]);

      let matched = 0;
      for (const [key, weight] of weights) if (pageStems.has(key)) matched += weight;
      let labelMatched = 0;
      for (const key of topicStems) if (labelStems.has(key)) labelMatched += weights.get(key) ?? 0;

      const coverage = totalWeight > 0 ? matched / totalWeight : 0;
      const labelCoverage = topicWeight > 0 ? labelMatched / topicWeight : 0;
      let combinedScore = 0.8 * coverage + 0.2 * labelCoverage;
      if (labelMatched > 0) reasons.push('title_overlap');
      // When embeddings are configured, blend max chunk cosine similarity directly
      // rather than relying on raw RRF scores (0.016–0.033 scale).
      const cosine = cosineScores.get(hit.page_path);
      if (cosine !== undefined && cosine > 0) {
        combinedScore = Math.max(combinedScore, 0.55 * cosine + 0.45 * combinedScore);
        reasons.push(`cosine:${cosine.toFixed(2)}`);
      }

      const pageTags = new Set(stored.frontmatter.tags.map((t) => t.toLowerCase()));
      const sharedTags = [...inputTags].filter((t) => pageTags.has(t));
      if (sharedTags.length > 0) {
        combinedScore += Math.min(sharedTags.length * 0.05, 0.1);
        reasons.push(`tag_overlap:${sharedTags.join(',')}`);
      }

      if (stored.frontmatter.workspace === workspace) {
        reasons.push('workspace_match');
      }

      candidates.push({
        page_path: stored.pagePath,
        page_id: stored.frontmatter.id,
        title: stored.frontmatter.title,
        workspace: stored.frontmatter.workspace,
        score: Number(Math.min(combinedScore, 0.99).toFixed(4)),
        match_reasons: reasons,
        current_revision: stored.revision,
        current_content_hash: stored.contentHash,
      });
    }

    candidates.sort((a, b) => b.score - a.score);
    const topCandidates = candidates.slice(0, limit);
    const topScore = topCandidates[0]?.score ?? 0;
    const secondScore = topCandidates[1]?.score ?? 0;

    let recommended_action: RoutingSuggestion['recommended_action'] = 'create_new';
    if (topScore >= ROUTE_UPDATE_THRESHOLD) {
      recommended_action = topScore - secondScore < AMBIGUOUS_MARGIN ? 'review_overlap' : 'update_existing';
    } else if (topScore >= ROUTE_REVIEW_THRESHOLD) {
      recommended_action = 'review_overlap';
    }

    const suggested_new_path = `${zone}/${workspace}/${slugifyPathSegment(input.topic)}.md`;

    return {
      recommended_action,
      suggested_new_path,
      workspace,
      candidates: topCandidates,
    };
  }
}
