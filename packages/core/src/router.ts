import type { AuthPrincipal, RoutingCandidate, RoutingSuggestion } from '@distral/shared';
import type { GitKnowledgeStore } from './git-store.js';
import type { PolicyEngine } from './policy.js';
import type { SearchIndex } from './search-index.js';

export interface RouteSuggestInput {
  topic: string;
  summary?: string;
  tags?: string[];
  workspace?: string;
  limit?: number;
}

function slugifyPathSegment(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'untitled-note'
  );
}

function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9_]+/i)
      .filter((t) => t.length >= 2),
  );
}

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

    const queryText = [input.topic, input.summary ?? '', ...(input.tags ?? [])]
      .join(' ')
      .trim();
    const limit = Math.min(Math.max(input.limit ?? 5, 1), 10);

    const searchHits = queryText
      ? await this.index.search({
          query: queryText,
          limit: 12,
          allowedWorkspaces: principal.workspaces,
          workspace: input.workspace,
          includeRaw: false,
        })
      : [];

    const topicTokens = tokenize(input.topic);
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
      let combinedScore = Math.min(hit.score * 25, 0.55);

      const titleTokens = tokenize(stored.frontmatter.title);
      const overlapCount = [...topicTokens].filter((t) => titleTokens.has(t)).length;
      if (topicTokens.size > 0 && overlapCount > 0) {
        const titleRatio = overlapCount / topicTokens.size;
        combinedScore += titleRatio * 0.3;
        reasons.push('title_overlap');
      }

      const pageTags = new Set(stored.frontmatter.tags.map((t) => t.toLowerCase()));
      const sharedTags = [...inputTags].filter((t) => pageTags.has(t));
      if (sharedTags.length > 0) {
        combinedScore += Math.min(sharedTags.length * 0.1, 0.2);
        reasons.push(`tag_overlap:${sharedTags.join(',')}`);
      }

      if (stored.frontmatter.workspace === workspace) {
        combinedScore += 0.05;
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

    let recommended_action: RoutingSuggestion['recommended_action'] = 'create_new';
    if (topScore >= 0.65) {
      recommended_action = 'update_existing';
    } else if (topScore >= 0.35) {
      recommended_action = 'review_overlap';
    }

    const suggested_new_path = `wiki/${workspace}/${slugifyPathSegment(input.topic)}.md`;

    return {
      recommended_action,
      suggested_new_path,
      workspace,
      candidates: topCandidates,
    };
  }
}
