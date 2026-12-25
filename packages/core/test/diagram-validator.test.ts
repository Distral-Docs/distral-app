import { execFileSync } from 'node:child_process';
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

  // Each of these is drawn by Mermaid 12 (checked with its parser), so none may be refused.
  it.each([
    ['ER relationships', 'erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  ORDER }|..|{ ITEM : has\n  ORDER {\n    string id\n  }'],
    ['one ER relationship', 'erDiagram\n  Foo||--|{Bar : has'],
    ['a sequence box', 'sequenceDiagram\n  box Purple Team\n  participant A\n  end\n  A->>B: hi'],
    ['an inch mark in message text', 'sequenceDiagram\n  A->>B: a 5" pipe'],
    ['a label over two lines', 'flowchart TD\n  A["first\nsubgraph second"] --> B'],
    ['statements on one line', 'flowchart TD; subgraph X; A-->B; end'],
    ['a directive over several lines', '%%{init: {\n  "theme": "dark"\n}}%%\nflowchart TD\n  A-->B'],
    ['a kanban board', 'kanban\n  todo[Todo]\n    a[Task]'],
    ['an xychart', 'xychart\n  x-axis [a, b]\n  bar [1, 2]'],
    ['a packet', 'packet-beta\n0-15: "Source Port"'],
    ['a treemap', 'treemap-beta\n"A"\n    "B": 10'],
    ['a class member with a quote', 'classDiagram\n  A : +x() "q'],
    ['a C4 boundary', 'C4Context\n  Person(a, "A")\n  Enterprise_Boundary(b, "B") {\n    System(c, "C")\n  }'],
  ])('accepts %s', (_name, diagram) => {
    expect(validateMermaidDiagrams(`\`\`\`mermaid\n${diagram}\n\`\`\``)).toEqual([]);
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

  it('lets a page that already has a broken diagram be edited, but not gain another', async () => {
    const { knowledge } = await setupService();
    const broken = '```mermaid\nbogusType\n  A --> B\n```\n';
    const created = await knowledge.createPage(human, {
      page_path: 'wiki/default/old.md',
      title: 'Old',
      workspace: 'default',
      page_type: 'note',
      content_markdown: '# Old\n',
      actor: 'alice',
      client: 'web',
      authorization_basis: basis,
    });
    // As left by a commit made outside Distral.
    const repo = knowledge.store.repoDir;
    await fs.appendFile(path.join(repo, 'wiki/default/old.md'), `\n${broken}`);
    execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-qam', 'outside']);
    const { revision } = await knowledge.store.readPageFile('wiki/default/old.md');
    expect(revision).not.toBe(created.revision);
    const update = (expected_revision: string, content_markdown: string) =>
      knowledge.updatePage(human, {
        page_path: 'wiki/default/old.md',
        expected_revision,
        content_markdown,
        actor: 'alice',
        client: 'web',
        change_summary: 'Edit text',
        authorization_basis: basis,
      });
    const saved = await update(revision, `# Old\n\nMore text.\n\n${broken}`);
    await expect(update(saved.revision, `# Old\n\n${broken}\n${broken}`)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
