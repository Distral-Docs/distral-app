import { z } from 'zod';
import {
  AuthorizationBasisSchema,
  PageTypeSchema,
  PolicyError,
  ValidationError,
  slugifyTitle,
  workspaceForNewPage,
  type AuthPrincipal,
  type PageType,
  type SourceRef,
} from '@distral/shared';
import type { KnowledgeService } from './knowledge-service.js';
import type { ProposalService } from './proposal-store.js';
import { ROUTE_REVIEW_THRESHOLD, type TopicRouter } from './router.js';

export const TicketPrioritySchema = z.enum(['urgent', 'high', 'medium', 'low']);
export type TicketPriority = z.infer<typeof TicketPrioritySchema>;

export const TicketTrackerSchema = z.enum(['linear', 'jira', 'github', 'other']);
export type TicketTracker = z.infer<typeof TicketTrackerSchema>;

export const FollowUpTicketDraftSchema = z.object({
  title: z.string().trim().min(1).max(200),
  priority: TicketPrioritySchema.optional(),
  owner: z.string().trim().max(120).optional(),
  tracker: TicketTrackerSchema.optional(),
  acceptance_criteria: z.string().trim().max(500).optional(),
});
export type FollowUpTicketDraft = z.infer<typeof FollowUpTicketDraftSchema>;

export const BrainstormDecisionSchema = z.object({
  decision: z.string().trim().min(1).max(600),
  rationale: z.string().trim().min(1).max(1000),
});
export type BrainstormDecision = z.infer<typeof BrainstormDecisionSchema>;

export const BrainstormRejectedAlternativeSchema = z.object({
  option: z.string().trim().min(1).max(400),
  reason_rejected: z.string().trim().min(1).max(800),
});

export const BrainstormSourceClientSchema = z.enum([
  'claude_mobile',
  'gemini_mobile',
  'chatgpt_voice',
  'claude_code',
  'antigravity',
  'web',
  'other',
]);

export const CaptureBrainstormInputSchema = z.object({
  topic: z.string().trim().min(2).max(160),
  summary: z.string().trim().min(1).max(8000),
  workspace: z.string().trim().min(1).max(64).optional(),
  page_path: z.string().trim().min(1).max(512).optional(),
  page_type: PageTypeSchema.optional(),
  decisions: z.array(BrainstormDecisionSchema).max(30).default([]),
  rejected_alternatives: z.array(BrainstormRejectedAlternativeSchema).max(20).default([]),
  specifics_and_numbers: z.array(z.string().trim().min(1).max(500)).max(40).default([]),
  open_questions: z.array(z.string().trim().min(1).max(500)).max(30).default([]),
  follow_up_tickets: z.array(FollowUpTicketDraftSchema).max(30).default([]),
  verbatim_excerpts: z.array(z.string().trim().min(1).max(2000)).max(15).default([]),
  tags: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  source_client: BrainstormSourceClientSchema.default('other'),
  mode: z.enum(['auto', 'create', 'propose']).default('auto'),
  expected_revision: z.string().min(1).max(80).optional(),
  raw_transcript: z.string().max(50000).optional(),
  actor: z.string().trim().min(1).max(120).optional(),
  authorization_basis: AuthorizationBasisSchema,
});
export type CaptureBrainstormInput = z.infer<typeof CaptureBrainstormInputSchema>;

export interface CaptureBrainstormResult {
  action_taken: 'created' | 'updated' | 'proposed';
  page_path: string;
  page_id?: string;
  revision?: string;
  proposal_id?: string;
  routed_from?: 'explicit' | 'topic_router';
  raw_path?: string;
  raw_capture_skipped?: boolean;
  /** Set when a new page was started although these cover something close to it. */
  similar_pages?: string[];
  decision_count: number;
  ticket_count: number;
  follow_up_tickets: FollowUpTicketDraft[];
  voice_confirmation: string;
}

export interface ExtractedActionItem {
  title: string;
  priority: TicketPriority;
  owner: string | null;
  tracker: TicketTracker;
  acceptance_criteria: string | null;
  source: 'table' | 'checkbox' | 'open_question';
}

export interface ExtractPageActionsResult {
  page_path: string;
  page_id: string;
  title: string;
  revision: string;
  total: number;
  actions: ExtractedActionItem[];
}

function isDocsSpecsPath(rawPath: string): boolean {
  const cleaned = rawPath.trim().replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  return (
    cleaned === 'docs/specs' ||
    cleaned.startsWith('docs/specs/') ||
    cleaned.includes('/docs/specs/') ||
    /^docs\/[^/]+\/specs(\/|$)/.test(cleaned)
  );
}

function escapeTableCell(raw: string | undefined): string {
  if (!raw) return '—';
  const cleaned = raw.replace(/\r?\n+/g, ' ').trim();
  if (!cleaned) return '—';
  return cleaned.replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
}

function splitMarkdownTableRow(line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|')) return [];
  const inner = trimmed.startsWith('|') ? trimmed.slice(1) : trimmed;
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!;
    if (ch === '\\' && inner[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  const tail = current.trim();
  if (tail.length > 0) cells.push(tail);
  return cells;
}

function isTableSeparatorRow(line: string): boolean {
  const cells = splitMarkdownTableRow(line);
  if (cells.length === 0) return false;
  return cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function normalizePriority(raw: string | undefined): TicketPriority {
  const low = (raw ?? '').trim().toLowerCase();
  if (low === 'urgent' || low === 'p0' || low === 'critical') return 'urgent';
  if (low === 'high' || low === 'p1') return 'high';
  if (low === 'low' || low === 'p3' || low === 'p4') return 'low';
  return 'medium';
}

function normalizeTracker(raw: string | undefined): TicketTracker {
  const low = (raw ?? '').trim().toLowerCase();
  if (low.includes('jira')) return 'jira';
  if (low.includes('github') || low.includes('gh')) return 'github';
  if (low.includes('linear')) return 'linear';
  if (low && low !== '—' && low !== '-') return 'other';
  return 'linear';
}

function cleanOptionalCell(raw: string | undefined): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || trimmed === '—' || trimmed === '-') return null;
  return trimmed;
}

/**
 * Deterministically renders structured voice/mobile brainstorm input into clean GFM Markdown.
 */
export function renderBrainstormMarkdown(
  input: Pick<
    CaptureBrainstormInput,
    | 'summary'
    | 'decisions'
    | 'rejected_alternatives'
    | 'specifics_and_numbers'
    | 'open_questions'
    | 'follow_up_tickets'
    | 'verbatim_excerpts'
  >,
): string {
  const parts: string[] = ['## Summary', '', input.summary.trim()];

  if (input.decisions.length > 0) {
    parts.push('', '## Key Decisions', '');
    for (const d of input.decisions) {
      parts.push(`- **${d.decision}** — ${d.rationale}`);
    }
  }

  if (input.rejected_alternatives.length > 0) {
    parts.push('', '## Rejected Alternatives', '');
    for (const alt of input.rejected_alternatives) {
      parts.push(`- **${alt.option}:** ${alt.reason_rejected}`);
    }
  }

  if (input.specifics_and_numbers.length > 0) {
    parts.push('', '## Specifics & Constraints', '');
    for (const item of input.specifics_and_numbers) {
      parts.push(`- ${item}`);
    }
  }

  if (input.open_questions.length > 0) {
    parts.push('', '## Open Questions', '');
    for (const q of input.open_questions) {
      parts.push(`- ${q}`);
    }
  }

  if (input.verbatim_excerpts.length > 0) {
    parts.push('', '## Verbatim Excerpts', '');
    for (const quote of input.verbatim_excerpts) {
      const quoted = quote
        .split(/\r?\n/)
        .map((line) => (line ? `> ${line}` : '>'))
        .join('\n');
      parts.push(quoted, '');
    }
    if (parts[parts.length - 1] === '') parts.pop();
  }

  if (input.follow_up_tickets.length > 0) {
    parts.push(
      '',
      '## Follow-up Tickets',
      '',
      '| Title | Priority | Owner | Tracker | Acceptance Criteria |',
      '| --- | --- | --- | --- | --- |',
    );
    for (const t of input.follow_up_tickets) {
      parts.push(
        `| ${escapeTableCell(t.title)} | ${escapeTableCell(t.priority ?? 'medium')} | ${escapeTableCell(t.owner)} | ${escapeTableCell(t.tracker ?? 'linear')} | ${escapeTableCell(t.acceptance_criteria)} |`,
      );
    }
  }

  return `${parts.join('\n').trim()}\n`;
}

function appendBrainstormSection(existingBody: string, topic: string, sectionMd: string): string {
  const dateStamp = new Date().toISOString().slice(0, 10);
  const demoted = sectionMd
    .split('\n')
    .map((line) => (line.startsWith('## ') ? `### ${line.slice(3)}` : line))
    .join('\n')
    .trim();
  const base = existingBody.trimEnd();
  return `${base}\n\n## Brainstorm: ${topic} (${dateStamp})\n\n${demoted}\n`;
}

function disambiguatePath(basePath: string, suffix: string): string {
  if (basePath.endsWith('.md')) {
    return `${basePath.slice(0, -3)}-${suffix}.md`;
  }
  return `${basePath}-${suffix}.md`;
}

/**
 * How the history names the app a chat came from: what the assistant said, else the name the app
 * registered with. An app can't take the web app's name, which marks edits people made themselves.
 */
function captureClient(principal: AuthPrincipal, source: CaptureBrainstormInput['source_client']): string {
  if (source !== 'other' && source !== 'web') return source;
  if (principal.actorType === 'human') return source === 'web' ? source : principal.clientId;
  const name = slugifyTitle(principal.clientName ?? '');
  return name && name !== 'web' && name !== 'distral-web-ui' ? name : principal.clientId;
}

/**
 * Captures a structured voice or mobile brainstorm into a canonical Markdown page
 * (or reviewable proposal when routing onto an existing page), with thinness gate,
 * `/docs/specs/` guardrail, and optional policy-gated `/raw/` transcript archiving.
 */
export async function captureBrainstorm(
  deps: {
    knowledge: KnowledgeService;
    router: Pick<TopicRouter, 'suggest'>;
    proposals: ProposalService;
  },
  principal: AuthPrincipal,
  rawInput: unknown,
): Promise<CaptureBrainstormResult> {
  const input = CaptureBrainstormInputSchema.parse(rawInput);
  deps.knowledge.policy.assertScope(principal, 'knowledge:write');

  // Thinness gate: prevent lossy 1-line recaps from landing in canonical docs.
  if (
    input.summary.trim().length < 40 &&
    input.decisions.length === 0 &&
    input.follow_up_tickets.length === 0 &&
    input.specifics_and_numbers.length === 0 &&
    input.open_questions.length === 0
  ) {
    throw new ValidationError(
      'Capture too brief — re-call capture_brainstorm with concrete decisions, rejected alternatives, specifics/numbers, open questions, or follow-up tickets from this session.',
      { reason: 'THIN_CAPTURE' },
    );
  }

  // Guard /docs/specs/ from direct brainstorm mutations; explicit propose mode stages a proposal.
  if (input.page_path && input.mode !== 'propose' && principal.actorType !== 'human' && isDocsSpecsPath(input.page_path)) {
    throw new PolicyError(
      'POLICY_VIOLATION',
      'Brainstorm capture cannot mutate /docs/specs/ directly. Route API notes to /wiki/ or submit a change proposal.',
      { page_path: input.page_path },
    );
  }

  const wsPolicy = await deps.knowledge.policy.loadWorkspacePolicy();
  const workspace = input.page_path
    ? workspaceForNewPage(input.page_path, input.workspace, wsPolicy.default_workspace)
    : (input.workspace ?? wsPolicy.default_workspace);
  // The page or proposal this turns into is checked when it is written.
  deps.knowledge.policy.assertMutationAuthorization(
    principal,
    wsPolicy,
    'create',
    workspace,
    input.authorization_basis,
    { page: 'each page' },
  );

  const actor = input.actor ?? principal.subject;
  const client = captureClient(principal, input.source_client);
  const pageType: PageType = input.page_type ?? (input.decisions.length > 0 ? 'decision' : 'note');
  const sectionMarkdown = renderBrainstormMarkdown(input);
  const fullMarkdown = `# ${input.topic}\n\n${sectionMarkdown}`;

  const sources: SourceRef[] = [];
  let rawPath: string | undefined;
  let rawCaptureSkipped = false;
  if (input.raw_transcript?.trim()) {
    if (wsPolicy.allow_raw_capture && principal.scopes.includes('raw:write')) {
      const captured = await deps.knowledge.captureRawSource(principal, {
        topic: input.topic,
        workspace,
        raw_content: input.raw_transcript,
        source_client: client,
        actor,
        authorization_basis: input.authorization_basis,
      });
      rawPath = captured.raw_path;
      sources.push({ type: 'raw_capture', ref: captured.raw_path, title: input.topic });
    } else {
      rawCaptureSkipped = true;
    }
  }

  const buildConfirmation = (
    actionTaken: CaptureBrainstormResult['action_taken'],
    savedPath: string,
    revOrProp: string,
  ) => {
    const counts: string[] = [];
    if (input.decisions.length > 0) {
      counts.push(`${input.decisions.length} decision${input.decisions.length === 1 ? '' : 's'}`);
    }
    if (input.follow_up_tickets.length > 0) {
      counts.push(
        `${input.follow_up_tickets.length} follow-up ticket${input.follow_up_tickets.length === 1 ? '' : 's'}`,
      );
    }
    const detail = counts.length > 0 ? ` (${counts.join(', ')})` : '';
    if (actionTaken === 'proposed') {
      return `Drafted proposal ${revOrProp} for ${savedPath}${detail}. Review and approve it in Distral Docs.`;
    }
    const verb = actionTaken === 'updated' ? 'Updated' : 'Saved';
    return `${verb} ${savedPath} at revision ${revOrProp.slice(0, 7)}${detail}.`;
  };

  // Explicit target path
  if (input.page_path) {
    const exists = await deps.knowledge.store.pageExists(input.page_path).catch(() => false);
    if (exists) {
      const current = await deps.knowledge.store.readPageFile(input.page_path);
      const mergedBody = appendBrainstormSection(current.body, input.topic, sectionMarkdown);
      if (input.mode !== 'propose' && input.expected_revision) {
        const updated = await deps.knowledge.updatePage(principal, {
          page_path: current.pagePath,
          expected_revision: input.expected_revision,
          content_markdown: mergedBody,
          tags: [...new Set([...current.frontmatter.tags, ...input.tags])],
          sources,
          actor,
          client,
          change_summary: `Voice brainstorm: ${input.topic}`,
          authorization_basis: input.authorization_basis,
        });
        return {
          action_taken: 'updated',
          page_path: updated.page_path,
          page_id: updated.page_id,
          revision: updated.revision,
          routed_from: 'explicit',
          ...(rawPath ? { raw_path: rawPath } : {}),
          ...(rawCaptureSkipped ? { raw_capture_skipped: true } : {}),
          decision_count: input.decisions.length,
          ticket_count: input.follow_up_tickets.length,
          follow_up_tickets: input.follow_up_tickets,
          voice_confirmation: buildConfirmation('updated', updated.page_path, updated.revision),
        };
      }
      const proposal = await deps.proposals.proposeChange(principal, {
        operation: 'update',
        page_path: current.pagePath,
        expected_revision: current.revision,
        content_markdown: mergedBody,
        tags: [...new Set([...current.frontmatter.tags, ...input.tags])],
        sources,
        actor,
        client,
        change_summary: `Voice brainstorm: ${input.topic}`,
        authorization_basis: input.authorization_basis,
      });
      return {
        action_taken: 'proposed',
        page_path: current.pagePath,
        proposal_id: proposal.id,
        routed_from: 'explicit',
        ...(rawPath ? { raw_path: rawPath } : {}),
        ...(rawCaptureSkipped ? { raw_capture_skipped: true } : {}),
        decision_count: input.decisions.length,
        ticket_count: input.follow_up_tickets.length,
        follow_up_tickets: input.follow_up_tickets,
        voice_confirmation: buildConfirmation('proposed', current.pagePath, proposal.id),
      };
    }

    if (input.mode === 'propose') {
      const proposal = await deps.proposals.proposeChange(principal, {
        operation: 'create',
        page_path: input.page_path,
        title: input.topic,
        workspace,
        page_type: pageType,
        tags: input.tags,
        content_markdown: fullMarkdown,
        sources,
        actor,
        client,
        change_summary: `Voice brainstorm: ${input.topic}`,
        authorization_basis: input.authorization_basis,
      });
      return {
        action_taken: 'proposed',
        page_path: input.page_path,
        proposal_id: proposal.id,
        routed_from: 'explicit',
        ...(rawPath ? { raw_path: rawPath } : {}),
        ...(rawCaptureSkipped ? { raw_capture_skipped: true } : {}),
        decision_count: input.decisions.length,
        ticket_count: input.follow_up_tickets.length,
        follow_up_tickets: input.follow_up_tickets,
        voice_confirmation: buildConfirmation('proposed', input.page_path, proposal.id),
      };
    }

    const created = await deps.knowledge.createPage(principal, {
      page_path: input.page_path,
      title: input.topic,
      workspace,
      page_type: pageType,
      tags: input.tags,
      content_markdown: fullMarkdown,
      sources,
      actor,
      client,
      change_summary: `Voice brainstorm: ${input.topic}`,
      authorization_basis: input.authorization_basis,
    });
    return {
      action_taken: 'created',
      page_path: created.page_path,
      page_id: created.page_id,
      revision: created.revision,
      routed_from: 'explicit',
      ...(rawPath ? { raw_path: rawPath } : {}),
      ...(rawCaptureSkipped ? { raw_capture_skipped: true } : {}),
      decision_count: input.decisions.length,
      ticket_count: input.follow_up_tickets.length,
      follow_up_tickets: input.follow_up_tickets,
      voice_confirmation: buildConfirmation('created', created.page_path, created.revision),
    };
  }

  // No explicit path: route deterministically via TopicRouter.
  const suggestion = await deps.router.suggest(principal, {
    topic: input.topic,
    summary: input.summary,
    tags: input.tags,
    workspace,
  });

  if (
    input.mode !== 'create' &&
    suggestion.recommended_action === 'update_existing' &&
    suggestion.candidates[0]
  ) {
    const target = suggestion.candidates[0];
    const current = await deps.knowledge.store.readPageFile(target.page_path);
    const mergedBody = appendBrainstormSection(current.body, input.topic, sectionMarkdown);
    const proposal = await deps.proposals.proposeChange(principal, {
      operation: 'update',
      page_path: target.page_path,
      expected_revision: current.revision,
      content_markdown: mergedBody,
      tags: [...new Set([...current.frontmatter.tags, ...input.tags])],
      sources,
      actor,
      client,
      change_summary: `Voice brainstorm routed to ${target.page_path}: ${input.topic}`,
      authorization_basis: input.authorization_basis,
    });
    return {
      action_taken: 'proposed',
      page_path: target.page_path,
      proposal_id: proposal.id,
      routed_from: 'topic_router',
      ...(rawPath ? { raw_path: rawPath } : {}),
      ...(rawCaptureSkipped ? { raw_capture_skipped: true } : {}),
      decision_count: input.decisions.length,
      ticket_count: input.follow_up_tickets.length,
      follow_up_tickets: input.follow_up_tickets,
      voice_confirmation: buildConfirmation('proposed', target.page_path, proposal.id),
    };
  }

  // Disambiguate new path if a file already exists there.
  let newPath = suggestion.suggested_new_path;
  if (await deps.knowledge.store.pageExists(newPath).catch(() => false)) {
    const dateSlug = new Date().toISOString().slice(0, 10);
    newPath = disambiguatePath(suggestion.suggested_new_path, dateSlug);
    let attempt = 2;
    while (await deps.knowledge.store.pageExists(newPath).catch(() => false)) {
      newPath = disambiguatePath(suggestion.suggested_new_path, `${dateSlug}-${attempt}`);
      attempt += 1;
    }
  }

  if (input.mode === 'propose') {
    const proposal = await deps.proposals.proposeChange(principal, {
      operation: 'create',
      page_path: newPath,
      title: input.topic,
      workspace,
      page_type: pageType,
      tags: input.tags,
      content_markdown: fullMarkdown,
      sources,
      actor,
      client,
      change_summary: `Voice brainstorm: ${input.topic}`,
      authorization_basis: input.authorization_basis,
    });
    return {
      action_taken: 'proposed',
      page_path: newPath,
      proposal_id: proposal.id,
      routed_from: 'topic_router',
      ...(rawPath ? { raw_path: rawPath } : {}),
      ...(rawCaptureSkipped ? { raw_capture_skipped: true } : {}),
      decision_count: input.decisions.length,
      ticket_count: input.follow_up_tickets.length,
      follow_up_tickets: input.follow_up_tickets,
      voice_confirmation: buildConfirmation('proposed', newPath, proposal.id),
    };
  }

  const created = await deps.knowledge.createPage(principal, {
    page_path: newPath,
    title: input.topic,
    workspace,
    page_type: pageType,
    tags: input.tags,
    content_markdown: fullMarkdown,
    sources,
    actor,
    client,
    change_summary: `Voice brainstorm: ${input.topic}`,
    authorization_basis: input.authorization_basis,
  });
  const similar = suggestion.candidates.filter((c) => c.score >= ROUTE_REVIEW_THRESHOLD).slice(0, 3);
  return {
    action_taken: 'created',
    page_path: created.page_path,
    page_id: created.page_id,
    revision: created.revision,
    routed_from: 'topic_router',
    ...(similar.length > 0 ? { similar_pages: similar.map((c) => c.page_path) } : {}),
    ...(rawPath ? { raw_path: rawPath } : {}),
    ...(rawCaptureSkipped ? { raw_capture_skipped: true } : {}),
    decision_count: input.decisions.length,
    ticket_count: input.follow_up_tickets.length,
    follow_up_tickets: input.follow_up_tickets,
    voice_confirmation: buildConfirmation('created', created.page_path, created.revision),
  };
}

/**
 * Pure linear-time scanner extracting deduplicated follow-up ticket drafts from:
 * 1. Markdown tables under `Follow-up Tickets` / `Action Items` headings
 * 2. Unchecked GFM task items (`- [ ] ...` / `* [ ] ...`)
 * 3. Optional bullets under `Open Questions` when `includeOpenQuestions` is true
 */
export function extractActionsFromMarkdown(
  markdown: string,
  options?: { includeOpenQuestions?: boolean },
): ExtractedActionItem[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const actions: ExtractedActionItem[] = [];
  const seen = new Set<string>();

  const push = (item: ExtractedActionItem) => {
    const key = item.title.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!key || seen.has(key)) return;
    seen.add(key);
    actions.push(item);
  };

  let inFence = false;
  let fenceChar: '`' | '~' | '' = '';
  let section: 'none' | 'tickets' | 'open_questions' = 'none';
  let tableHeader: string[] | null = null;
  let expectingSeparator = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();

    // Track fenced code blocks.
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      const ch = trimmed[0] as '`' | '~';
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
      } else if (ch === fenceChar) {
        inFence = false;
        fenceChar = '';
      }
      tableHeader = null;
      expectingSeparator = false;
      continue;
    }
    if (inFence) continue;

    // Detect ATX headings (## / ###).
    if (trimmed.startsWith('#')) {
      let hashEnd = 0;
      while (hashEnd < trimmed.length && trimmed[hashEnd] === '#') hashEnd += 1;
      if (hashEnd >= 1 && hashEnd <= 6 && trimmed[hashEnd] === ' ') {
        const headingText = trimmed.slice(hashEnd + 1).trim().toLowerCase();
        if (headingText.includes('follow-up ticket') || headingText.includes('action item')) {
          section = 'tickets';
        } else if (headingText.includes('open question')) {
          section = 'open_questions';
        } else {
          section = 'none';
        }
        tableHeader = null;
        expectingSeparator = false;
        continue;
      }
    }

    // Parse Markdown tables inside Follow-up Tickets / Action Items sections.
    if (section === 'tickets' && trimmed.startsWith('|')) {
      if (!tableHeader) {
        const cells = splitMarkdownTableRow(trimmed).map((c) => c.toLowerCase());
        if (cells.some((c) => c.includes('title') || c.includes('action') || c.includes('task'))) {
          tableHeader = cells;
          expectingSeparator = true;
        }
        continue;
      }
      if (expectingSeparator) {
        expectingSeparator = false;
        if (isTableSeparatorRow(trimmed)) continue;
      }
      const row = splitMarkdownTableRow(trimmed);
      if (row.length === 0) continue;
      const col = (match: (h: string) => boolean): string | undefined => {
        const idx = tableHeader!.findIndex(match);
        return idx >= 0 ? row[idx] : undefined;
      };
      const title = col((h) => h.includes('title') || h.includes('action') || h.includes('task'));
      if (title && title !== '—' && title !== '-') {
        push({
          title,
          priority: normalizePriority(col((h) => h.includes('priority'))),
          owner: cleanOptionalCell(col((h) => h.includes('owner') || h.includes('assignee'))),
          tracker: normalizeTracker(col((h) => h.includes('tracker') || h.includes('system'))),
          acceptance_criteria: cleanOptionalCell(
            col((h) => h.includes('acceptance') || h.includes('criteria') || h.includes('notes')),
          ),
          source: 'table',
        });
      }
      continue;
    } else if (tableHeader && !trimmed.startsWith('|')) {
      tableHeader = null;
      expectingSeparator = false;
    }

    // Unchecked GFM task items anywhere outside code fences.
    if (
      trimmed.startsWith('- [ ] ') ||
      trimmed.startsWith('* [ ] ') ||
      trimmed.startsWith('- [ ]\t') ||
      trimmed.startsWith('* [ ]\t')
    ) {
      const title = trimmed.slice(6).trim();
      if (title) {
        push({
          title,
          priority: 'medium',
          owner: null,
          tracker: 'linear',
          acceptance_criteria: null,
          source: 'checkbox',
        });
      }
      continue;
    }

    // Optional open questions bullets.
    if (
      options?.includeOpenQuestions &&
      section === 'open_questions' &&
      (trimmed.startsWith('- ') || trimmed.startsWith('* '))
    ) {
      const title = trimmed.slice(2).trim();
      if (title) {
        push({
          title,
          priority: 'low',
          owner: null,
          tracker: 'linear',
          acceptance_criteria: null,
          source: 'open_question',
        });
      }
    }
  }

  return actions;
}

/**
 * Reads a canonical wiki page and returns its structured, deduplicated follow-up action items.
 */
export async function extractPageActions(
  deps: { knowledge: KnowledgeService },
  principal: AuthPrincipal,
  input: {
    page_path?: string;
    page_id?: string;
    include_open_questions?: boolean;
  },
): Promise<ExtractPageActionsResult> {
  const page = await deps.knowledge.readPage(principal, {
    page_path: input.page_path,
    page_id: input.page_id,
    include_backlinks: false,
    include_recent_revisions: false,
  });
  const actions = extractActionsFromMarkdown(page.content_markdown, {
    includeOpenQuestions: input.include_open_questions,
  });
  return {
    page_path: page.page_path,
    page_id: page.frontmatter.id,
    title: page.frontmatter.title,
    revision: page.revision,
    total: actions.length,
    actions,
  };
}
