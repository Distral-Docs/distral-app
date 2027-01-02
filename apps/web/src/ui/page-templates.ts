import type { PageTreeNode } from '../api';

export interface PageTemplate {
  id: 'overview' | 'decision' | 'runbook' | 'notes';
  label: string;
  description: string;
  pageType: string;
  titlePlaceholder: string;
  defaultTitle: string;
  markdown: string;
}

export const PAGE_TEMPLATES: readonly PageTemplate[] = [
  {
    id: 'overview',
    label: 'Project Overview',
    description: 'Goals, key pieces, and links in one place',
    pageType: 'architecture',
    titlePlaceholder: 'e.g. Billing Service Overview',
    defaultTitle: 'Project Overview',
    markdown: `## Goal

What problem does this project solve, and who relies on it?

## Key components

- **Component A:** Responsibility and owner
- **Component B:** Responsibility and owner

## Links & resources

- Add related docs with \`[[page-name]]\``,
  },
  {
    id: 'decision',
    label: 'Decision Record',
    description: 'Capture what you decided and why',
    pageType: 'decision',
    titlePlaceholder: 'e.g. Use Postgres for session storage',
    defaultTitle: 'Decision Record',
    markdown: `## Context

What situation or constraint prompted this decision?

## Decision

State the decision clearly in one or two sentences.

## Alternatives considered

- **Option A:** Why it was not chosen
- **Option B:** Why it was not chosen

## Consequences

What gets easier, and what trade-offs do we accept?`,
  },
  {
    id: 'runbook',
    label: 'Team Runbook',
    description: 'Step-by-step guide anyone can follow',
    pageType: 'runbook',
    titlePlaceholder: 'e.g. On-call rollback guide',
    defaultTitle: 'Team Runbook',
    markdown: `## When to use this guide

Describe the symptom, alert, or recurring task that triggers this runbook.

## Steps

1. Check the current status and recent changes.
2. Run the mitigation step below.
3. Confirm recovery and notify the channel.

## Rollback & escalation

- Who to contact if steps above do not resolve the issue.`,
  },
  {
    id: 'notes',
    label: 'Meeting Notes',
    description: 'Decisions and next steps from a chat',
    pageType: 'note',
    titlePlaceholder: 'e.g. Weekly product sync',
    defaultTitle: 'Meeting Notes',
    markdown: `## Attendees & context

- Attendees:
- Goal:

## Decisions made

- Record the concrete outcomes here.

## Action items

- [ ] Owner — next step (due date)`,
  },
];

export interface SampleStarterPage {
  page_path: string;
  title: string;
  page_type: string;
  tags: string[];
  content_markdown: string;
}

export const SAMPLE_STARTER_PAGES: readonly SampleStarterPage[] = [
  {
    page_path: 'wiki/getting-started/welcome.md',
    title: 'Welcome to Distral',
    page_type: 'guide',
    tags: ['onboarding'],
    content_markdown: `This sample space shows how Distral keeps team knowledge organized, linked, and ready for AI assistants.

## What to explore next

- Open [[getting-started/architecture|System Architecture]] to see how pages link together.
- Open [[getting-started/team-runbook|Deployment Runbook]] to try editing, commenting, or verifying a page.
- Press **⌘K** (or **Ctrl+K**) to search across every doc instantly.

## Connect your AI assistant

Once you finish exploring, click **Connect AI** in the sidebar to let Claude, ChatGPT, or coding agents read and propose updates directly against these docs.`,
  },
  {
    page_path: 'wiki/getting-started/architecture.md',
    title: 'System Architecture',
    page_type: 'architecture',
    tags: ['architecture', 'sample'],
    content_markdown: `A lightweight overview page linked from [[getting-started/welcome|Welcome to Distral]].

## Core flow

1. People and AI assistants draft updates in plain Markdown.
2. Changes touching locked sections or conflicting edits wait in **Review & Activity**.
3. Approved pages stay versioned so you can always inspect or restore earlier versions.

## Operational guide

For release steps and rollback instructions, see [[getting-started/team-runbook|Deployment Runbook]].`,
  },
  {
    page_path: 'wiki/getting-started/team-runbook.md',
    title: 'Deployment Runbook',
    page_type: 'runbook',
    tags: ['runbook', 'sample'],
    content_markdown: `Steps for shipping safely, linked from [[getting-started/architecture|System Architecture]].

## Before releasing

- Confirm checks are green on the main branch.
- Verify no open conflicts remain in **Fact Checks**.

## Rollback

If error rates rise after deploy, revert the latest release and note the root cause in a new Decision Record.`,
  },
];

export function findPageTemplate(id?: string): PageTemplate | undefined {
  if (!id) return undefined;
  return PAGE_TEMPLATES.find((t) => t.id === id);
}

/** Normalizes a space name into a safe URL/path slug. */
export function slugifySpace(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'default';
}

/** Lists unique top-level spaces from the tree (always including 'default' if empty). */
/** Where developer docs live, beside `wiki/`. The sidebar shows them under one heading. */
export const DOCS_ROOT = 'docs';

export function extractSpaces(tree: readonly PageTreeNode[]): string[] {
  const seen = new Set<string>();
  for (const node of tree) {
    if (node.type === 'dir' && node.name.trim() && node.path !== DOCS_ROOT) {
      seen.add(node.name.trim());
    }
  }
  if (seen.size === 0) return ['default'];
  return [...seen].sort((a, b) => a.localeCompare(b));
}

/** Extracts the space slug from a wiki/<space>/... or docs/<space>/... path. */
export function spaceOfPath(pagePath: string): string {
  const clean = pagePath.trim().replace(/^\/+/, '');
  const parts = clean.split('/');
  if ((parts[0] === 'wiki' || parts[0] === DOCS_ROOT) && parts.length >= 2 && parts[1] && !parts[1].endsWith('.md')) {
    return parts[1];
  }
  return 'default';
}

/** Replaces the space segment of a wiki/ or docs/ path while preserving subdirectories/filename. */
export function replaceSpaceInPath(pagePath: string, nextSpace: string): string {
  const slug = slugifySpace(nextSpace);
  const clean = pagePath.trim().replace(/^\/+/, '');
  const root = clean.startsWith(`${DOCS_ROOT}/`) ? DOCS_ROOT : 'wiki';
  if (!clean.startsWith(`${root}/`)) {
    return `wiki/${slug}/`;
  }
  const rest = clean.slice(root.length + 1);
  if (!rest) return `${root}/${slug}/`;
  const slashIdx = rest.indexOf('/');
  if (slashIdx === -1) {
    return rest.endsWith('.md') ? `${root}/${slug}/${rest}` : `${root}/${slug}/`;
  }
  const tail = rest.slice(slashIdx + 1);
  return `${root}/${slug}/${tail}`;
}

/**
 * The body of a page made from an extension's template. The editor shows the title above the
 * page, so a heading that is only the title is left out.
 */
export function fillTemplate(markdown: string, today: Date = new Date()): string {
  const date = [today.getFullYear(), today.getMonth() + 1, today.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  return markdown
    .replace(/^#[ \t]+\{\{title\}\}[ \t]*(?:\r?\n)*/, '')
    .replaceAll('{{date}}', date)
    .replaceAll('{{title}}', 'this page');
}
