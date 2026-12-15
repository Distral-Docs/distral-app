import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AuthPrincipal, RoutingSuggestion } from '@distral/shared';
import { AuditStore, GitKnowledgeStore, KnowledgeService, ProposalService, SqliteSearchIndex } from '../../src/index.js';
import { ROUTE_CASES, ROUTE_PAGES, type RouteCase } from './corpus.js';

export interface RouteOutcome {
  case: RouteCase;
  suggestion: RoutingSuggestion;
  pass: boolean;
  /** For new-topic cases: offered as an overlap to review rather than a clean "create". */
  soft: boolean;
}

const principal: AuthPrincipal = {
  subject: 'eval@local',
  clientId: 'route-eval',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['*'],
  authType: 'pat',
  actorType: 'agent',
};

/** Builds the corpus wiki in a temp dir, routes every case, and cleans up. */
export async function runRouteEval(): Promise<RouteOutcome[]> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-route-eval-'));
  const index = new SqliteSearchIndex(path.join(dir, 'index.db'));
  try {
    const store = new GitKnowledgeStore(path.join(dir, 'repo'));
    const knowledge = new KnowledgeService({ store, index, audit: new AuditStore(index.db) });
    await knowledge.init();
    const proposals = new ProposalService({ db: index.db, knowledge });
    proposals.init();
    for (const p of ROUTE_PAGES) {
      await knowledge.createPage(principal, {
        page_path: p.path,
        title: p.title,
        page_type: p.page_type,
        tags: p.tags,
        content_markdown: p.body,
        actor: 'route-eval',
        client: 'route-eval',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Seed routing eval' },
      });
    }
    const outcomes: RouteOutcome[] = [];
    for (const c of ROUTE_CASES) {
      const suggestion = await proposals.suggestRoute(principal, { topic: c.topic, summary: c.summary, tags: c.tags });
      const top = suggestion.candidates[0]?.page_path;
      const pass =
        c.expect === null
          ? suggestion.recommended_action === 'create_new'
          : top === c.expect && suggestion.recommended_action !== 'create_new';
      const soft = c.expect === null && suggestion.recommended_action === 'review_overlap';
      outcomes.push({ case: c, suggestion, pass, soft });
    }
    return outcomes;
  } finally {
    index.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}
