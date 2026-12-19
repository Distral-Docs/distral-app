import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuthPrincipal } from '@distral/shared';
import {
  AuditStore,
  CommentService,
  GitKnowledgeStore,
  KnowledgeService,
  ProposalService,
  SqliteSearchIndex,
  analyzeImportDocuments,
  htmlToCanonicalMarkdown,
} from '@distral/core';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

const principal: AuthPrincipal = {
  subject: 'reviewer@local',
  clientId: 'distral-web-ui',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['*'],
  authType: 'oauth',
  actorType: 'human',
};

async function setupPhase4() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-p4-test-'));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));

  const store = new GitKnowledgeStore(path.join(dir, 'repo'));
  const index = new SqliteSearchIndex(path.join(dir, 'index.db'));
  const audit = new AuditStore(index.db);
  const knowledge = new KnowledgeService({ store, index, audit });
  await knowledge.init();

  const proposals = new ProposalService({ db: index.db, knowledge });
  proposals.init();

  const comments = new CommentService({ db: index.db, knowledge });
  comments.init();

  cleanups.push(() => index.close());
  return { dir, store, index, knowledge, proposals, comments };
}

describe('Phase 4: Margin Comments & Confluence/Markdown Import Triage', () => {
  it('creates, resolves, reopens, and deterministically merges margin comments into section headings', async () => {
    const { knowledge, comments } = await setupPhase4();

    await knowledge.createPage(principal, {
      page_path: 'wiki/distral/auth-spec.md',
      title: 'Auth Spec',
      page_type: 'spec',
      tags: ['oauth'],
      content_markdown:
        '# Auth Spec\n\n## Token Policy\nTokens expire after 7 days.\n\n## Audit\nAll commits include trailers.\n',
      actor: 'alice',
      client: 'web',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Create Auth Spec' },
    });

    const c1 = await comments.createComment(principal, {
      page_path: 'wiki/distral/auth-spec.md',
      section_heading: 'Token Policy',
      body: 'Clarify PAT revocation behavior.',
      suggested_markdown: '- Revoked PATs fail immediately at ingress.',
    });
    expect(c1.status).toBe('open');
    expect(comments.listComments(principal, { page_path: 'wiki/distral/auth-spec.md' })).toHaveLength(1);

    const resolved = await comments.resolveComment(principal, {
      comment_id: c1.id,
      action: 'resolve',
      actor: 'reviewer@local',
      client: 'web',
    });
    expect(resolved.comment.status).toBe('resolved');

    const reopened = await comments.resolveComment(principal, {
      comment_id: c1.id,
      action: 'reopen',
      actor: 'reviewer@local',
      client: 'web',
    });
    expect(reopened.comment.status).toBe('open');

    const merged = await comments.resolveComment(principal, {
      comment_id: c1.id,
      action: 'merge',
      actor: 'reviewer@local',
      client: 'web',
    });
    expect(merged.comment.status).toBe('merged');
    expect(merged.committed_revision).toBeTruthy();

    const updatedPage = await knowledge.readPage(principal, {
      page_path: 'wiki/distral/auth-spec.md',
    });
    expect(updatedPage.content_markdown).toContain('- Revoked PATs fail immediately at ingress.');
    // Ensure it landed before ## Audit (inside ## Token Policy)
    const idxBullet = updatedPage.content_markdown.indexOf('Revoked PATs fail immediately');
    const idxAudit = updatedPage.content_markdown.indexOf('## Audit');
    expect(idxBullet).toBeLessThan(idxAudit);
  });

  it('converts Confluence HTML to clean GFM and classifies Active Canon, Synthesize, and Zombie docs', async () => {
    const { knowledge, proposals } = await setupPhase4();

    await knowledge.createPage(principal, {
      page_path: 'wiki/distral/distral-architecture.md',
      title: 'Distral Docs Architecture',
      page_type: 'architecture',
      tags: ['architecture', 'mcp'],
      content_markdown:
        '# Distral Docs Architecture\n\nMCP Streamable HTTP ingress backed by Git + SQLite FTS5.\n',
      actor: 'alice',
      client: 'web',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Create architecture doc' },
    });

    const converted = htmlToCanonicalMarkdown(`
      <h1>Database Topology</h1>
      <p>Uses <strong>SQLite WAL</strong> and <a href="https://example.com">fts5</a>.</p>
      <table>
        <tr><th>Component</th><th>Role</th></tr>
        <tr><td>Git</td><td>Canon</td></tr>
      </table>
    `);
    expect(converted).toContain('# Database Topology');
    expect(converted).toContain('**SQLite WAL**');
    expect(converted).toContain('| Component | Role |');
    expect(converted).toContain('| Git | Canon |');

    const items = await analyzeImportDocuments({
      proposals,
      principal,
      workspace: 'distral',
      documents: [
        {
          filename: 'distral-docs-architecture.html',
          content:
            '<h1>Distral Docs Architecture</h1><p>Updated notes on Distral Docs Architecture, MCP Streamable HTTP ingress, Git canon, and SQLite FTS5 search rebuildable anytime.</p>',
        },
        {
          filename: 'rate-limit-rfc.md',
          content:
            '# Rate Limiting RFC\n\nAll public endpoints apply sliding-window token bucket rate limits per client IP and authenticated principal across edge POPs so burst traffic remains isolated and predictable.\n',
        },
        {
          filename: 'old-soap-bridge.md',
          content: '# Deprecated SOAP Bridge\n\nDeprecated in 2021. Do not use.',
        },
      ],
    });

    expect(items).toHaveLength(3);
    expect(items[0]?.suggested_action).toBe('synthesize');
    expect(items[0]?.overlap_target_path).toBe('wiki/distral/distral-architecture.md');
    expect(items[1]?.suggested_action).toBe('active_canon');
    expect(items[2]?.suggested_action).toBe('zombie');
  });

  it('escapes backslashes in table cells on HTML import', () => {
    const converted = htmlToCanonicalMarkdown(`
      <table>
        <tr><th>Path</th><th>Pattern</th></tr>
        <tr><td>C:\\temp\\</td><td>a|b</td></tr>
      </table>
    `);
    expect(converted).toContain('| C:\\\\temp\\\\ | a\\|b |');
  });

  it('decodes entities once and keeps code as written on HTML import', () => {
    const converted = htmlToCanonicalMarkdown(`
      <p>Write &amp;lt;b&amp;gt; for bold, and a &lt; b &amp; c.</p>
      <pre><code>if (a &lt; b) return &lt;div&gt;;
  done();</code></pre>
      <p>Inline <code>x &lt; y</code></p>
    `);
    // `&amp;lt;` is the text "&lt;", which Markdown has to see escaped to show it.
    expect(converted).toContain('Write &amp;lt;b&amp;gt; for bold, and a &lt; b & c.');
    expect(converted).toContain('```\nif (a < b) return <div>;\n  done();\n```');
    expect(converted).toContain('Inline `x < y`');
  });

  it('drops scripts, styles, comments and page chrome on HTML import', () => {
    const converted = htmlToCanonicalMarkdown(`
      <html><head><title>Export</title><style>p { color: red }</style></head>
      <body><nav>Menu</nav><!-- note -->
      <h2>Setup</h2><script>alert(1)</script ><p>Line one<br>line two</p>
      <script>alert(2)</script\t\n bar>
      <ul class="task-list"><li data-task-state="complete">Done</li><li>Open<ul><li>Sub</li></ul></li></ul>
      <ol><li>First<li>Second</ol>
      <blockquote><p>Quoted <em>text</em></p></blockquote>
      </body></html>
    `);
    expect(converted).toBe(
      ['## Setup', 'Line one\nline two', '- [x] Done\n- [ ] Open\n  - Sub', '1. First\n2. Second', '> Quoted *text*'].join('\n\n'),
    );
  });

  it('converts HTML in time proportional to its size, even with unclosed tags', () => {
    const started = performance.now();
    htmlToCanonicalMarkdown('<p>'.repeat(300_000));
    htmlToCanonicalMarkdown('<div>'.repeat(200_000));
    htmlToCanonicalMarkdown(`<script>${'<!--'.repeat(200_000)}`);
    htmlToCanonicalMarkdown('&amp'.repeat(250_000));
    // The old regex converter took minutes on the first of these.
    expect(performance.now() - started).toBeLessThan(10_000);
  });
});
