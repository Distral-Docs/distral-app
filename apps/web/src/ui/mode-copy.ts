/**
 * Simple mode and Developer mode: the same features, worded for two audiences.
 *
 * Simple mode is for people who write docs and never think about Git: it says "Version
 * history" for commits, "Needs review" for proposals and stale pages, "Lock section" for
 * `<!-- human:lock -->`, and "Connect AI" for MCP, OAuth and tokens. Developer mode keeps
 * the precise terms and shows the extra fields (Git path, review SLA, commit note, raw
 * relation targets, the Markdown and Split views).
 *
 * The choice is per person and per browser, stored under `storageKey`, so two workspaces
 * on one host (Distral Cloud's `/w/<name>`) keep their own. Cloud workspaces start in
 * Simple mode; a self-hosted server starts in Developer mode, as it always looked.
 */
import { BASE_PATH, storageKey } from './base-path';

export type UiMode = 'simple' | 'developer';

type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStore(): KeyValueStore | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null; // Storage can be blocked (private mode, policies).
  }
}

/** True for a Distral Cloud workspace, which the server serves under `/w/<name>`. */
export function isCloudWorkspace(basePath: string = BASE_PATH): boolean {
  return /^\/w\/[^/]+/.test(basePath);
}

/** Developer mode is on by default for self-hosted servers and off in Cloud workspaces and read-only demos. */
export function defaultDeveloperMode(basePath: string = BASE_PATH, readOnlyDemo: boolean = false): boolean {
  return !readOnlyDemo && !isCloudWorkspace(basePath);
}

export function developerModeKey(subject: string, basePath: string = BASE_PATH): string {
  return storageKey(`distral:developer-mode:${subject}`, basePath);
}

export function loadDeveloperMode(
  subject: string,
  basePath: string = BASE_PATH,
  store: KeyValueStore | null = defaultStore(),
  readOnlyDemo: boolean = false,
): boolean {
  try {
    const raw = store?.getItem(developerModeKey(subject, basePath));
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch {
    // Unreadable storage falls back to the default.
  }
  return defaultDeveloperMode(basePath, readOnlyDemo);
}

export function saveDeveloperMode(
  subject: string,
  on: boolean,
  basePath: string = BASE_PATH,
  store: KeyValueStore | null = defaultStore(),
): void {
  try {
    store?.setItem(developerModeKey(subject, basePath), on ? 'true' : 'false');
  } catch {
    // A full or blocked store only means the choice isn't remembered next time.
  }
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Every label that differs between the two modes, in one place. */
export interface ModeCopy {
  mode: UiMode;
  // Page history
  historyButton: string;
  revisionChip: (sha: string) => string;
  revisionTitle: (sha: string, subject: string, date: string) => string;
  revisionHeading: (sha: string, when: string) => string;
  // Locked sections
  lockLabel: string;
  lockDescription: string;
  lockPill: string;
  // Review and activity
  activitySubtitle: string;
  filterFreshness: (n: number) => string;
  filterPending: (n: number) => string;
  filterResolved: (n: number) => string;
  /** `n` is a string like "40+" when there are older entries that aren't loaded. */
  filterAudit: (n: number | string) => string;
  auditHeading: (n: number | string) => string;
  pendingHeading: (n: number) => string;
  resolvedHeading: (n: number) => string;
  approve: string;
  approving: string;
  /** What the note on a reviewed suggestion says when the reviewer left none. */
  defaultDecision: (note: string) => string;
  freshnessHeading: (days: number) => string;
  freshnessChips: (s: { verified: number; active: number; due_soon: number; stale: number }) => string[];
  verifyButtonTitle: string;
  // Facts & Conflicts
  factsNavLabel: string;
  factsHeading: string;
  factsSubtitle: string;
  factsTabs: { conflicts: string; claims: string; entities: string };
  factsAccept: string;
  factsEvidence: string;
  // AI connections
  connectAiLabel: string;
  connectAiSubtitle: string;
  endpointLabel: string;
  advancedLabel: string;
  connectTabs: { clients: string; sync: string; tokens: string; webhooks: string };
  addressLabel: string;
  tryItLabel: string;
  // Sidebar
  emptySpacesLabel: string;
  // Margin drawer
  sourcesHeading: (n: number) => string;
  detailsHeading: string;
}

const SIMPLE: ModeCopy = {
  mode: 'simple',
  historyButton: 'Version history',
  revisionChip: () => 'Version history',
  revisionTitle: (_sha, subject, date) => `${subject} (${date})`,
  revisionHeading: (_sha, when) => when,
  lockLabel: 'Lock section',
  lockDescription: "AI assistants can't change it",
  lockPill: "Locked section · AI can't change it",
  activitySubtitle: 'Review changes AI assistants suggest, and see what changed and when.',
  filterFreshness: (n) => `Review dates (${n})`,
  filterPending: (n) => `Needs review (${n})`,
  filterResolved: (n) => `Reviewed (${n})`,
  filterAudit: (n) => `Activity (${n})`,
  auditHeading: (n) => `Recent activity (${n})`,
  pendingHeading: (n) => `Needs review (${n})`,
  resolvedHeading: (n) => `Reviewed (${n})`,
  approve: 'Approve',
  approving: 'Saving…',
  defaultDecision: (note) => (note === 'Approved and committed' || note === 'Rejected during review' ? '' : note),
  freshnessHeading: (days) => `Page reviews · every ${days} days`,
  freshnessChips: (s) => [
    `${s.verified} verified`,
    `${plural(s.active, 'page', 'pages')} not yet verified`,
    `${s.due_soon + s.stale} need review`,
  ],
  verifyButtonTitle: 'Mark this page as checked and up to date',
  factsNavLabel: 'Fact Checks',
  factsHeading: 'Fact Checks',
  factsSubtitle: 'Catch contradictions across your docs and lock in the right answer.',
  factsTabs: { conflicts: 'Conflicts', claims: 'Tracked Facts', entities: 'Topics' },
  factsAccept: 'Use this answer',
  factsEvidence: 'See evidence',
  connectAiLabel: 'Connect AI',
  connectAiSubtitle: 'Your AI apps can read and write these pages',
  endpointLabel: 'Your wiki’s address for AI assistants',
  advancedLabel: 'Advanced: access tokens and OAuth apps',
  connectTabs: { clients: 'AI apps', sync: 'Code repos', tokens: 'Access tokens', webhooks: 'Webhooks' },
  addressLabel: 'Address',
  tryItLabel: 'Once it’s connected, try it out.',
  emptySpacesLabel: 'Your spaces will show here.',
  sourcesHeading: (n) => `Sources (${n})`,
  detailsHeading: 'Page details',
};

const DEVELOPER: ModeCopy = {
  mode: 'developer',
  historyButton: 'History',
  revisionChip: (sha) => `rev ${sha.slice(0, 7)}`,
  revisionTitle: (sha, subject, date) => `${sha.slice(0, 7)} · ${subject} (${date})`,
  revisionHeading: (sha, when) => `${sha.slice(0, 7)} · ${when}`,
  lockLabel: 'Human lock',
  lockDescription: 'Wraps <!-- distral:lock --> (or <!-- human:lock -->); assistant proposals cannot overwrite it',
  lockPill: 'Human-locked · Protected',
  activitySubtitle: 'Approve agent-proposed edits, inspect conflict hunks, and trace canonical commits.',
  filterFreshness: (n) => `Freshness (${n})`,
  filterPending: (n) => `Pending (${n})`,
  filterResolved: (n) => `Resolved (${n})`,
  filterAudit: (n) => `Timetable (${n})`,
  auditHeading: (n) => `Mutation timetable (${n})`,
  pendingHeading: (n) => `Pending proposals (${n})`,
  resolvedHeading: (n) => `Resolved proposals (${n})`,
  approve: 'Approve & merge',
  approving: 'Merging…',
  defaultDecision: (note) => note,
  freshnessHeading: (days) => `Freshness SLAs · ${days}d default cycle`,
  freshnessChips: (s) => [
    `${s.verified} verified`,
    `${s.active} unverified active`,
    `${s.due_soon} due soon · ${s.stale} stale`,
  ],
  verifyButtonTitle: 'Stamp human verification for the Freshness SLA',
  factsNavLabel: 'Facts & Conflicts',
  factsHeading: 'Facts & Conflicts',
  factsSubtitle: 'Resolve competing claims, verify canonical facts, and inspect provenance across sources.',
  factsTabs: { conflicts: 'Conflicts', claims: 'Claims', entities: 'Entities' },
  factsAccept: 'Accept & verify',
  factsEvidence: 'Provenance',
  connectAiLabel: 'MCP & API Keys',
  connectAiSubtitle: 'Connect coding assistants and manage scoped personal access tokens',
  endpointLabel: 'Streamable HTTP MCP Endpoint',
  advancedLabel: 'Personal access tokens, OAuth clients and relay',
  connectTabs: { clients: 'AI Clients', sync: 'Git & CI Sync', tokens: 'Tokens & OAuth', webhooks: 'Webhooks & Tools' },
  addressLabel: 'MCP URL',
  tryItLabel: 'Test once connected, or copy optional voice handoff instructions.',
  emptySpacesLabel: 'Your spaces will show here.',
  sourcesHeading: (n) => `Provenance & citations (${n})`,
  detailsHeading: 'Document details',
};

export function modeCopy(developerMode: boolean): ModeCopy {
  return developerMode ? DEVELOPER : SIMPLE;
}
