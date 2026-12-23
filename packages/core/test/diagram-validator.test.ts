import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuthPrincipal } from '@distral/shared';
import {
  AuditStore,
  GitKnowledgeStore,
  KnowledgeService,
  STRUCTURED_PAGE_TEMPLATES,
  SqliteSearchIndex,
  openStateDb,
  validateMermaidDiagrams,
} from '@distral/core';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

const human: AuthPrincipal = {
  subject: 'alice@local',
  clientId: 'distral-web-ui',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['*'],
  authType: 'oauth',
  actorType: 'human',
  role: 'owner',
};
const basis = { mode: 'user_directed' as const, user_intent_summary: 'Validate diagram rules' };

async function setupService() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-diag-'));
  const gitStore = new GitKnowledgeStore(path.join(dir, 'repo'));
  const index = new SqliteSearchIndex(path.join(dir, 'index.db'));
  const db = openStateDb(path.join(dir, 'state.db'));
  const audit = new AuditStore(db);
  audit.init();
  const knowledge = new KnowledgeService({
    store: gitStore,
    index,
    audit,
    assetStagingDir: path.join(dir, 'assets'),
  });
  await knowledge.init();
  cleanups.push(async () => {
    db.close();
    index.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { knowledge };
}

describe('validateMermaidDiagrams', () => {
  it('accepts valid Mermaid and C4 diagrams plus frontmatter and comments', () => {
    const md = [
      '# Architecture',
      '',
      '```mermaid',
      '---',
      'title: Payment Flow',
      '---',
      '%% leading comment',
      'flowchart TD',
      '  subgraph Edge["Edge Layer"]',
      '    A["Client"] --> B["Gateway"]',
      '  end',
      '```',
      '',
      '```mermaid',
      'sequenceDiagram',
      '  alt healthy',
      '    A->>B: ok',
      '  else degraded',
      '    A->>B: fallback',
      '  end',
      '```',
      '',
      '```mermaid',
      'classDiagram',
      '  class Service {',
      '    +run() void',
      '  }',
      '```',
      '',
      '~~~mermaid',
      'C4Container',
      '  Container(api, "API", "TS", "Server")',
      '~~~',
      '',
      '```ts',
      'const ignored = "unclosed inside non-mermaid fence',
      '```',
    ].join('\n');
    expect(validateMermaidDiagrams(md)).toEqual([]);
  });

  it('flags unclosed fences, empty diagrams, unknown types, unbalanced blocks, quotes, and braces', () => {
    expect(validateMermaidDiagrams('```mermaid\nflowchart TD\n  A-->B')).toMatchObject([
      { code: 'UNCLOSED_FENCE', line: 1 },
    ]);
    expect(validateMermaidDiagrams('```mermaid\n%% only a comment\n```')).toMatchObject([
      { code: 'EMPTY_DIAGRAM' },
    ]);
    expect(validateMermaidDiagrams('```mermaid\nunknownChart\n  A-->B\n```')).toMatchObject([
      { code: 'UNKNOWN_DIAGRAM_TYPE', diagram_type: 'unknownChart' },
    ]);
    expect(validateMermaidDiagrams('```mermaid\nflowchart TD\n  subgraph G\n  A-->B\n```')).toMatchObject([
      { code: 'UNBALANCED_SUBGRAPH' },
    ]);
    expect(validateMermaidDiagrams('```mermaid\nsequenceDiagram\n  loop retry\n  A->>B: ping\n```')).toMatchObject([
      { code: 'UNBALANCED_SUBGRAPH' },
    ]);
    expect(validateMermaidDiagrams('```mermaid\nflowchart TD\n  A["unclosed --> B\n```')).toMatchObject([
      { code: 'UNCLOSED_QUOTE' },
    ]);
    expect(validateMermaidDiagrams('```mermaid\nerDiagram\n  USER {\n    string id\n```')).toMatchObject([
      { code: 'UNBALANCED_BRACES' },
    ]);
  });

  it('ships valid Mermaid/C4 blocks in every structured page template', () => {
    expect(STRUCTURED_PAGE_TEMPLATES.map((t) => t.id)).toEqual([
      'decision',
      'architecture',
      'runbook',
      'spec',
    ]);
    for (const tpl of STRUCTURED_PAGE_TEMPLATES) {
      expect(validateMermaidDiagrams(tpl.content_markdown)).toEqual([]);
    }
  });
});

describe('KnowledgeService diagram validation & schema templates', () => {
  it('exposes templates in getSchema(), reports diagram_issues in validatePage(), and rejects broken diagrams on write', async () => {
    const { knowledge } = await setupService();
    const schema = await knowledge.getSchema(human);
    expect(schema.templates).toHaveLength(4);

    const broken = '# Bad\n\n```mermaid\nbogusType\n  A --> B\n```\n';
    const check = await knowledge.validatePage(human, {
      page_type: 'architecture',
      content_markdown: broken,
    });
    expect(check.diagram_issues).toMatchObject([{ code: 'UNKNOWN_DIAGRAM_TYPE' }]);

    await expect(
      knowledge.createPage(human, {
        page_path: 'wiki/default/bad-diagram.md',
        title: 'Bad Diagram',
        workspace: 'default',
        page_type: 'architecture',
        content_markdown: broken,
        actor: 'alice',
        client: 'web',
        authorization_basis: basis,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    const created = await knowledge.createPage(human, {
      page_path: 'wiki/default/good-diagram.md',
      title: 'Good Diagram',
      workspace: 'default',
      page_type: 'architecture',
      content_markdown: STRUCTURED_PAGE_TEMPLATES[1]!.content_markdown,
      actor: 'alice',
      client: 'web',
      authorization_basis: basis,
    });
    expect(created.revision).toBeTruthy();

    await expect(
      knowledge.updatePage(human, {
        page_path: 'wiki/default/good-diagram.md',
        expected_revision: created.revision,
        content_markdown: broken,
        actor: 'alice',
        client: 'web',
        change_summary: 'Break diagram',
        authorization_basis: basis,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
