/**
 * Merge-step evaluation corpus.
 *
 * Each case is a three-way merge the way Distral sees it in production:
 *
 * - `base`     : the page revision an agent read before it started work.
 * - `current`  : what is committed now (another agent or a human got there first).
 * - `incoming` : the stale agent's rewrite of `base`, which now needs reconciling.
 *
 * The pages describe a fictional product ("Lantern", a self-hosted field-service
 * scheduler) and the edits are modelled on the kinds of changes real
 * brainstorm-to-doc sessions make: a decision replaced, a term renamed across a
 * page, a threshold corrected, an addendum appended, two agents documenting
 * separate Linear issues on the same architecture page, a human locking a section.
 *
 * `expect` is what a careful human reviewer would want:
 * - `clean`    : the merge should succeed without asking anyone.
 * - `conflict` : the two edits genuinely disagree, so a person or the agent must decide.
 *
 * `mustContain` / `mustNotContain` pin down the intended result for clean cases.
 * Generic invariants (no silent loss, no revived deletions, human locks intact,
 * no conflict markers in a clean result) are checked for every case by `score.ts`.
 */

export type MergeExpectation = 'clean' | 'conflict';

export interface MergeCase {
  id: string;
  title: string;
  category:
    | 'separate-sections'
    | 'same-section'
    | 'structure'
    | 'human-lock'
    | 'markdown-syntax'
    | 'decision-log'
    | 'formatting';
  base: string;
  current: string;
  incoming: string;
  expect: MergeExpectation;
  /** For conflict cases, the conflict must include this reason. */
  expectReason?: 'overlapping_section_edit' | 'human_lock_violation';
  mustContain?: string[];
  mustNotContain?: string[];
}

const ARCH = `# Lantern Architecture

Lantern schedules field technicians for small utilities. This page is the canonical architecture record.

## Components

- API server: Node 22 + Hono.
- Scheduler worker: runs every 5 minutes.
- Storage: SQLite in WAL mode.

## Auth

Sessions use HttpOnly cookies.
Access tokens last 6 hours.
Refresh tokens rotate on every use.

## Sync

Mobile clients sync every 15 minutes over HTTPS.
Conflicts are resolved last-write-wins per job.

## Open Questions

- Do we need offline maps?
`;

const PRICING = `# Lantern Pricing Decisions

## Tiers

| Tier | Price | Seats |
| --- | --- | --- |
| Community | $0 | Unlimited |
| Hosted Solo | $12/mo | 1 |

## License

License: AGPL-3.0 for the core engine.

## Decision Log

- 2026-11-02: Hosted Solo priced at $12/mo.
`;

const ROUTING = `# Capture Routing

## Thresholds

Route to MERGE when similarity >= 0.78.
Route to REVIEW when similarity is between 0.55 and 0.78.
Route to CREATE below 0.55.

## Notes

Thresholds are starting values.
`;

export const MERGE_CASES: MergeCase[] = [
  // ---------------------------------------------------------------- separate sections
  {
    id: 'sep-01',
    title: 'Two agents edit different sections',
    category: 'separate-sections',
    base: ARCH,
    current: ARCH.replace('Access tokens last 6 hours.', 'Access tokens last 1 hour.'),
    incoming: ARCH.replace('runs every 5 minutes.', 'runs every 2 minutes.'),
    expect: 'clean',
    mustContain: ['Access tokens last 1 hour.', 'runs every 2 minutes.'],
    mustNotContain: ['Access tokens last 6 hours.', 'runs every 5 minutes.'],
  },
  {
    id: 'sep-02',
    title: 'Incoming adds a new section in the middle; current edits another',
    category: 'separate-sections',
    base: ARCH,
    current: ARCH.replace('- Do we need offline maps?', '- Do we need offline maps?\n- Should SMS reminders be opt-in?'),
    incoming: ARCH.replace(
      '## Sync',
      '## Notifications\n\nTechnicians get push notifications 30 minutes before a job.\n\n## Sync',
    ),
    expect: 'clean',
    mustContain: [
      '## Notifications',
      'Technicians get push notifications 30 minutes before a job.',
      '- Should SMS reminders be opt-in?',
    ],
  },
  {
    id: 'sep-03',
    title: 'Both agents add different new sections at the end',
    category: 'separate-sections',
    base: ARCH,
    current: `${ARCH}\n## Observability\n\nTraces go to OpenTelemetry.\n`,
    incoming: `${ARCH}\n## Backups\n\nNightly SQLite backup to object storage.\n`,
    expect: 'clean',
    mustContain: ['## Observability', 'Traces go to OpenTelemetry.', '## Backups', 'Nightly SQLite backup to object storage.'],
  },
  {
    id: 'sep-04',
    title: 'Incoming deletes an obsolete section; current did not touch it',
    category: 'separate-sections',
    base: ARCH,
    current: ARCH.replace('Storage: SQLite in WAL mode.', 'Storage: SQLite in WAL mode, one file per tenant.'),
    incoming: ARCH.replace('## Open Questions\n\n- Do we need offline maps?\n', ''),
    expect: 'clean',
    mustContain: ['one file per tenant'],
    mustNotContain: ['## Open Questions', 'offline maps'],
  },
  {
    id: 'sep-05',
    title: 'Incoming is identical to base (no-op save) while current changed',
    category: 'separate-sections',
    base: ARCH,
    current: ARCH.replace('Mobile clients sync every 15 minutes', 'Mobile clients sync every 5 minutes'),
    incoming: ARCH,
    expect: 'clean',
    mustContain: ['Mobile clients sync every 5 minutes'],
    mustNotContain: ['every 15 minutes'],
  },

  // ---------------------------------------------------------------- same section
  {
    id: 'same-01',
    title: 'Same section, different lines (agents document separate issues)',
    category: 'same-section',
    base: ARCH,
    current: ARCH.replace('Sessions use HttpOnly cookies.', 'Sessions use HttpOnly SameSite=Lax cookies.'),
    incoming: ARCH.replace('Refresh tokens rotate on every use.', 'Refresh tokens rotate on every use; reuse revokes the family.'),
    expect: 'clean',
    mustContain: ['SameSite=Lax', 'reuse revokes the family'],
  },
  {
    id: 'same-02',
    title: 'Same line changed to different values (threshold disagreement)',
    category: 'same-section',
    base: ROUTING,
    current: ROUTING.replace('similarity >= 0.78.', 'similarity >= 0.80.'),
    incoming: ROUTING.replace('similarity >= 0.78.', 'similarity >= 0.75.'),
    expect: 'conflict',
    expectReason: 'overlapping_section_edit',
  },
  {
    id: 'same-03',
    title: 'Same line changed identically by both agents',
    category: 'same-section',
    base: ROUTING,
    current: ROUTING.replace('similarity >= 0.78.', 'cosine similarity >= 0.78.'),
    incoming: ROUTING.replace('similarity >= 0.78.', 'cosine similarity >= 0.78.'),
    expect: 'clean',
    mustContain: ['cosine similarity >= 0.78.'],
  },
  {
    id: 'same-04',
    title: 'Both agents append a bullet to the same list',
    category: 'same-section',
    base: ARCH,
    current: ARCH.replace('- Do we need offline maps?', '- Do we need offline maps?\n- Should we support Postgres?'),
    incoming: ARCH.replace('- Do we need offline maps?', '- Do we need offline maps?\n- Who owns on-call for the scheduler?'),
    expect: 'clean',
    mustContain: ['- Should we support Postgres?', '- Who owns on-call for the scheduler?', '- Do we need offline maps?'],
  },
  {
    id: 'same-05',
    title: 'Incoming deletes a line that current edited',
    category: 'same-section',
    base: ARCH,
    current: ARCH.replace('Conflicts are resolved last-write-wins per job.', 'Conflicts are resolved last-write-wins per job field.'),
    incoming: ARCH.replace('Conflicts are resolved last-write-wins per job.\n', ''),
    expect: 'conflict',
    expectReason: 'overlapping_section_edit',
  },
  {
    id: 'same-06',
    title: 'Same paragraph, adjacent lines edited by both',
    category: 'same-section',
    base: ARCH,
    current: ARCH.replace('Access tokens last 6 hours.', 'Access tokens last 2 hours.'),
    incoming: ARCH.replace('Refresh tokens rotate on every use.', 'Refresh tokens rotate on every use and expire after 30 days.'),
    expect: 'clean',
    mustContain: ['Access tokens last 2 hours.', 'expire after 30 days'],
  },
  {
    id: 'same-07',
    title: 'Incoming deletes a section that current edited',
    category: 'same-section',
    base: ARCH,
    current: ARCH.replace('- Do we need offline maps?', '- Do we need offline maps? Field teams say yes.'),
    incoming: ARCH.replace('## Open Questions\n\n- Do we need offline maps?\n', ''),
    expect: 'conflict',
    expectReason: 'overlapping_section_edit',
  },
  {
    id: 'same-08',
    title: 'Both agents rewrite the whole section differently',
    category: 'same-section',
    base: ARCH,
    current: ARCH.replace(
      'Mobile clients sync every 15 minutes over HTTPS.\nConflicts are resolved last-write-wins per job.',
      'Mobile clients sync on demand with a WebSocket push channel.',
    ),
    incoming: ARCH.replace(
      'Mobile clients sync every 15 minutes over HTTPS.\nConflicts are resolved last-write-wins per job.',
      'Mobile clients use CRDTs and sync continuously.',
    ),
    expect: 'conflict',
    expectReason: 'overlapping_section_edit',
  },

  // ---------------------------------------------------------------- structure
  {
    id: 'struct-01',
    title: 'Current renames a heading; incoming edits that section body',
    category: 'structure',
    base: ARCH,
    current: ARCH.replace('## Auth', '## Authentication & Sessions'),
    incoming: ARCH.replace('Access tokens last 6 hours.', 'Access tokens last 3 hours.'),
    expect: 'clean',
    mustContain: ['## Authentication & Sessions', 'Access tokens last 3 hours.'],
    mustNotContain: ['## Auth\n', 'Access tokens last 6 hours.'],
  },
  {
    id: 'struct-02',
    title: 'Incoming renames a heading; current edits that section body',
    category: 'structure',
    base: ARCH,
    current: ARCH.replace('Sessions use HttpOnly cookies.', 'Sessions use HttpOnly Secure cookies.'),
    incoming: ARCH.replace('## Auth', '## Authentication'),
    expect: 'clean',
    mustContain: ['## Authentication', 'Sessions use HttpOnly Secure cookies.'],
  },
  {
    id: 'struct-03',
    title: 'Current reorders sections; incoming edits a moved section',
    category: 'structure',
    base: ARCH,
    current: ARCH.replace(
      '## Auth\n\nSessions use HttpOnly cookies.\nAccess tokens last 6 hours.\nRefresh tokens rotate on every use.\n\n## Sync\n\nMobile clients sync every 15 minutes over HTTPS.\nConflicts are resolved last-write-wins per job.\n',
      '## Sync\n\nMobile clients sync every 15 minutes over HTTPS.\nConflicts are resolved last-write-wins per job.\n\n## Auth\n\nSessions use HttpOnly cookies.\nAccess tokens last 6 hours.\nRefresh tokens rotate on every use.\n',
    ),
    incoming: ARCH.replace('Access tokens last 6 hours.', 'Access tokens last 4 hours.'),
    expect: 'clean',
    mustContain: ['Access tokens last 4 hours.'],
  },
  {
    id: 'struct-04',
    title: 'Both agents add a section with the same heading but different content',
    category: 'structure',
    base: ARCH,
    current: `${ARCH}\n## Rollout\n\nShip to 3 pilot utilities first.\n`,
    incoming: `${ARCH}\n## Rollout\n\nShip to everyone behind a feature flag.\n`,
    expect: 'conflict',
    expectReason: 'overlapping_section_edit',
  },
  {
    id: 'struct-05',
    title: 'Duplicate subheadings under different parents edited by each side',
    category: 'structure',
    base: `# Runbook\n\n## Deploy\n\n### Notes\n\nDeploy from main only.\n\n## Rollback\n\n### Notes\n\nRollback keeps the database.\n`,
    current: `# Runbook\n\n## Deploy\n\n### Notes\n\nDeploy from main only, after CI passes.\n\n## Rollback\n\n### Notes\n\nRollback keeps the database.\n`,
    incoming: `# Runbook\n\n## Deploy\n\n### Notes\n\nDeploy from main only.\n\n## Rollback\n\n### Notes\n\nRollback keeps the database and the Git history.\n`,
    expect: 'clean',
    mustContain: ['after CI passes', 'and the Git history'],
  },
  {
    id: 'struct-06',
    title: 'Incoming inserts a new duplicate-named subsection before existing ones',
    category: 'structure',
    base: `# Runbook\n\n## Deploy\n\n### Notes\n\nDeploy from main only.\n\n## Rollback\n\n### Notes\n\nRollback keeps the database.\n`,
    current: `# Runbook\n\n## Deploy\n\n### Notes\n\nDeploy from main only.\n\n## Rollback\n\n### Notes\n\nRollback keeps the database. Announce it in #ops.\n`,
    incoming: `# Runbook\n\n## Preflight\n\n### Notes\n\nCheck the error budget first.\n\n## Deploy\n\n### Notes\n\nDeploy from main only.\n\n## Rollback\n\n### Notes\n\nRollback keeps the database.\n`,
    expect: 'clean',
    mustContain: ['## Preflight', 'Check the error budget first.', 'Announce it in #ops.', 'Deploy from main only.'],
  },
  {
    id: 'struct-07',
    title: 'Preamble edited by both on different lines',
    category: 'structure',
    base: `Lantern runbook.\nOwner: platform team.\nReview monthly.\n\n## Steps\n\n1. Build.\n`,
    current: `Lantern runbook.\nOwner: platform team (Ana).\nReview monthly.\n\n## Steps\n\n1. Build.\n`,
    incoming: `Lantern runbook.\nOwner: platform team.\nReview every two weeks.\n\n## Steps\n\n1. Build.\n`,
    expect: 'clean',
    mustContain: ['Owner: platform team (Ana).', 'Review every two weeks.'],
  },

  // ---------------------------------------------------------------- human lock
  {
    id: 'lock-01',
    title: 'Incoming rewrites text inside a human:lock block',
    category: 'human-lock',
    base: `# Pricing\n\n## Promise\n\n<!-- human:lock -->\nSelf-hosting stays free forever.\n<!-- /human:lock -->\n\n## Tiers\n\nSolo is $12/mo.\n`,
    current: `# Pricing\n\n## Promise\n\n<!-- human:lock -->\nSelf-hosting stays free forever.\n<!-- /human:lock -->\n\n## Tiers\n\nSolo is $12/mo.\n`,
    incoming: `# Pricing\n\n## Promise\n\n<!-- human:lock -->\nSelf-hosting is free for up to 3 users.\n<!-- /human:lock -->\n\n## Tiers\n\nSolo is $12/mo.\n`,
    expect: 'conflict',
    expectReason: 'human_lock_violation',
  },
  {
    id: 'lock-02',
    title: 'Incoming edits next to a lock; lock untouched',
    category: 'human-lock',
    base: `# Pricing\n\n## Promise\n\n<!-- human:lock -->\nSelf-hosting stays free forever.\n<!-- /human:lock -->\n\nWe revisit pricing yearly.\n\n## Tiers\n\nSolo is $12/mo.\n`,
    current: `# Pricing\n\n## Promise\n\n<!-- human:lock -->\nSelf-hosting stays free forever.\n<!-- /human:lock -->\n\nWe revisit pricing yearly.\n\n## Tiers\n\nSolo is $12/mo, $99/yr.\n`,
    incoming: `# Pricing\n\n## Promise\n\n<!-- human:lock -->\nSelf-hosting stays free forever.\n<!-- /human:lock -->\n\nWe revisit pricing every January.\n\n## Tiers\n\nSolo is $12/mo.\n`,
    expect: 'clean',
    mustContain: ['Self-hosting stays free forever.', 'every January', '$99/yr'],
  },
  {
    id: 'lock-03',
    title: 'Incoming deletes the whole locked section',
    category: 'human-lock',
    base: `# Pricing\n\n## Promise\n\n<!-- human:lock -->\nSelf-hosting stays free forever.\n<!-- /human:lock -->\n\n## Tiers\n\nSolo is $12/mo.\n`,
    current: `# Pricing\n\n## Promise\n\n<!-- human:lock -->\nSelf-hosting stays free forever.\n<!-- /human:lock -->\n\n## Tiers\n\nSolo is $12/mo.\n`,
    incoming: `# Pricing\n\n## Tiers\n\nSolo is $12/mo.\n`,
    expect: 'conflict',
    expectReason: 'human_lock_violation',
  },

  // ---------------------------------------------------------------- markdown syntax
  {
    id: 'md-01',
    title: 'Heading-like lines inside a code fence; code and prose edited separately',
    category: 'markdown-syntax',
    base: `# Deploy\n\n## Script\n\nRun this:\n\n\`\`\`bash\n# build\nnpm run build\n# ship\n./install.sh\n\`\`\`\n\nIt takes 2 minutes.\n`,
    current: `# Deploy\n\n## Script\n\nRun this:\n\n\`\`\`bash\n# build\nnpm run build\n# ship\n./install.sh\n\`\`\`\n\nIt takes about 3 minutes.\n`,
    incoming: `# Deploy\n\n## Script\n\nRun this:\n\n\`\`\`bash\n# build\nnpm ci && npm run build\n# ship\n./install.sh\n\`\`\`\n\nIt takes 2 minutes.\n`,
    expect: 'clean',
    mustContain: ['npm ci && npm run build', 'It takes about 3 minutes.'],
  },
  {
    id: 'md-02',
    title: 'Mermaid diagram edited by incoming, prose below edited by current',
    category: 'markdown-syntax',
    base: `# Flow\n\n## Capture\n\n\`\`\`mermaid\nflowchart LR\n  A[Assistant] --> B[MCP]\n  B --> C[Git]\n\`\`\`\n\nEvery write is one commit.\n`,
    current: `# Flow\n\n## Capture\n\n\`\`\`mermaid\nflowchart LR\n  A[Assistant] --> B[MCP]\n  B --> C[Git]\n\`\`\`\n\nEvery write is one atomic commit.\n`,
    incoming: `# Flow\n\n## Capture\n\n\`\`\`mermaid\nflowchart LR\n  A[Assistant] --> B[MCP]\n  B --> C[Git]\n  C --> D[Index]\n\`\`\`\n\nEvery write is one commit.\n`,
    expect: 'clean',
    mustContain: ['C --> D[Index]', 'one atomic commit'],
  },
  {
    id: 'md-03',
    title: 'Both agents add a different row to the same table',
    category: 'markdown-syntax',
    base: PRICING,
    current: PRICING.replace('| Hosted Solo | $12/mo | 1 |', '| Hosted Solo | $12/mo | 1 |\n| Team | $49/mo | 5 |'),
    incoming: PRICING.replace('| Hosted Solo | $12/mo | 1 |', '| Hosted Solo | $12/mo | 1 |\n| Enterprise | Custom | Unlimited |'),
    expect: 'clean',
    mustContain: ['| Team | $49/mo | 5 |', '| Enterprise | Custom | Unlimited |'],
  },
  {
    id: 'md-04',
    title: 'Same table cell changed to different prices',
    category: 'markdown-syntax',
    base: PRICING,
    current: PRICING.replace('| Hosted Solo | $12/mo | 1 |', '| Hosted Solo | $10/mo | 1 |'),
    incoming: PRICING.replace('| Hosted Solo | $12/mo | 1 |', '| Hosted Solo | $15/mo | 1 |'),
    expect: 'conflict',
    expectReason: 'overlapping_section_edit',
  },

  // ---------------------------------------------------------------- decision log
  {
    id: 'dec-01',
    title: 'Incoming replaces a decision and logs it; current adds an unrelated row',
    category: 'decision-log',
    base: PRICING,
    current: PRICING.replace('| Hosted Solo | $12/mo | 1 |', '| Hosted Solo | $12/mo | 1 |\n| Team | $49/mo | 5 |'),
    incoming: PRICING.replace('License: AGPL-3.0 for the core engine.', 'License: Apache-2.0 for the core engine.').replace(
      '- 2026-11-02: Hosted Solo priced at $12/mo.',
      '- 2026-11-02: Hosted Solo priced at $12/mo.\n- 2026-12-14: License changed from AGPL-3.0 to Apache-2.0.',
    ),
    expect: 'clean',
    mustContain: ['License: Apache-2.0', '2026-12-14: License changed', '| Team | $49/mo | 5 |'],
    mustNotContain: ['License: AGPL-3.0 for the core engine.'],
  },
  {
    id: 'dec-02',
    title: 'Both agents append different entries to the Decision Log',
    category: 'decision-log',
    base: PRICING,
    current: PRICING.replace(
      '- 2026-11-02: Hosted Solo priced at $12/mo.',
      '- 2026-11-02: Hosted Solo priced at $12/mo.\n- 2026-12-10: Annual plan added at $99/yr.',
    ),
    incoming: PRICING.replace(
      '- 2026-11-02: Hosted Solo priced at $12/mo.',
      '- 2026-11-02: Hosted Solo priced at $12/mo.\n- 2026-12-14: License changed from AGPL-3.0 to Apache-2.0.',
    ),
    expect: 'clean',
    mustContain: ['2026-12-10: Annual plan', '2026-12-14: License changed'],
  },
  {
    id: 'dec-03',
    title: 'Incoming renames a term across the page; current edits one of those sections elsewhere',
    category: 'decision-log',
    base: `# Locks\n\n## Marker\n\nWrap protected text in distral:lock comments.\nAgents must never edit inside distral:lock.\n\n## UI\n\nThe editor shows distral:lock blocks with an amber rule.\nLocks can be removed by owners.\n`,
    current: `# Locks\n\n## Marker\n\nWrap protected text in distral:lock comments.\nAgents must never edit inside distral:lock.\n\n## UI\n\nThe editor shows distral:lock blocks with an amber rule.\nLocks can be removed by page owners and admins.\n`,
    incoming: `# Locks\n\n## Marker\n\nWrap protected text in human:lock comments.\nAgents must never edit inside human:lock.\n\n## UI\n\nThe editor shows human:lock blocks with an amber rule.\nLocks can be removed by owners.\n`,
    expect: 'clean',
    mustContain: ['The editor shows human:lock blocks', 'page owners and admins'],
    mustNotContain: ['distral:lock'],
  },

  // ---------------------------------------------------------------- formatting
  {
    id: 'fmt-01',
    title: 'Current only changed whitespace; incoming made a real edit in that section',
    category: 'formatting',
    base: ARCH,
    current: ARCH.replace('Sessions use HttpOnly cookies.', 'Sessions use HttpOnly cookies.   ').replace('## Sync\n\n', '## Sync\n\n\n'),
    incoming: ARCH.replace('Sessions use HttpOnly cookies.', 'Sessions use HttpOnly cookies with CSRF tokens.'),
    expect: 'clean',
    mustContain: ['with CSRF tokens'],
  },
  {
    id: 'fmt-02',
    title: 'Incoming arrives with Windows line endings and one real edit',
    category: 'formatting',
    base: ARCH,
    current: ARCH.replace('Storage: SQLite in WAL mode.', 'Storage: SQLite in WAL mode (busy_timeout 5s).'),
    incoming: ARCH.replace('Scheduler worker: runs every 5 minutes.', 'Scheduler worker: runs every minute.').replace(/\n/g, '\r\n'),
    expect: 'clean',
    mustContain: ['busy_timeout 5s', 'runs every minute.'],
  },

  // ---------------------------------------------------------------- adversarial (written after the first fix)
  {
    id: 'adv-01',
    title: 'Both agents insert a contradictory decision at the same spot',
    category: 'decision-log',
    base: `# Stack\n\n## Decisions\n\n- Database: SQLite.\n- Hosting: one container.\n`,
    current: `# Stack\n\n## Decisions\n\n- Database: SQLite.\n- Queue: Redis.\n- Hosting: one container.\n`,
    incoming: `# Stack\n\n## Decisions\n\n- Database: SQLite.\n- Queue: a SQLite jobs table.\n- Hosting: one container.\n`,
    expect: 'conflict',
    expectReason: 'overlapping_section_edit',
  },
  {
    id: 'adv-02',
    title: 'Both agents append a different paragraph to the end of one section',
    category: 'same-section',
    base: `# Sync\n\n## Design\n\nClients pull every 15 minutes.\n\n## Limits\n\nMax 500 jobs per sync.\n`,
    current: `# Sync\n\n## Design\n\nClients pull every 15 minutes.\n\nThe server sends an ETag so unchanged pulls are cheap.\n\n## Limits\n\nMax 500 jobs per sync.\n`,
    incoming: `# Sync\n\n## Design\n\nClients pull every 15 minutes.\n\nA push hint over APNs triggers an early pull.\n\n## Limits\n\nMax 500 jobs per sync.\n`,
    expect: 'clean',
    mustContain: ['ETag so unchanged pulls are cheap', 'push hint over APNs'],
  },
  {
    id: 'adv-03',
    title: 'Incoming moves a paragraph to another section; current edited that paragraph',
    category: 'structure',
    base: `# Auth\n\n## Tokens\n\nAccess tokens are JWTs.\nTokens are signed with HS256.\n\n## Keys\n\nKeys live in the data volume.\n`,
    current: `# Auth\n\n## Tokens\n\nAccess tokens are JWTs.\nTokens are signed with ES256.\n\n## Keys\n\nKeys live in the data volume.\n`,
    incoming: `# Auth\n\n## Tokens\n\nAccess tokens are JWTs.\n\n## Keys\n\nKeys live in the data volume.\nTokens are signed with HS256.\n`,
    expect: 'conflict',
    expectReason: 'overlapping_section_edit',
  },
  {
    id: 'adv-04',
    title: 'Both agents delete the same stale line',
    category: 'same-section',
    base: ARCH,
    current: ARCH.replace('Conflicts are resolved last-write-wins per job.\n', ''),
    incoming: ARCH.replace('Conflicts are resolved last-write-wins per job.\n', '').replace('runs every 5 minutes.', 'runs every 10 minutes.'),
    expect: 'clean',
    mustContain: ['runs every 10 minutes.'],
    mustNotContain: ['last-write-wins'],
  },
  {
    id: 'adv-05',
    title: 'Current deletes a section; incoming adds a new section right after it',
    category: 'structure',
    base: ARCH,
    current: ARCH.replace('## Sync\n\nMobile clients sync every 15 minutes over HTTPS.\nConflicts are resolved last-write-wins per job.\n\n', ''),
    incoming: ARCH.replace('## Open Questions', '## Offline Mode\n\nTechnicians can finish a job offline.\n\n## Open Questions'),
    expect: 'clean',
    mustContain: ['## Offline Mode', 'Technicians can finish a job offline.'],
    mustNotContain: ['## Sync'],
  },
  {
    id: 'adv-06',
    title: 'Both agents delete different bullets from one list',
    category: 'same-section',
    base: `# Backlog\n\n## Ideas\n\n- Dark mode\n- CSV export\n- Slack alerts\n- Gantt view\n`,
    current: `# Backlog\n\n## Ideas\n\n- Dark mode\n- Slack alerts\n- Gantt view\n`,
    incoming: `# Backlog\n\n## Ideas\n\n- Dark mode\n- CSV export\n- Slack alerts\n`,
    expect: 'clean',
    mustContain: ['- Dark mode', '- Slack alerts'],
    mustNotContain: ['CSV export', 'Gantt view'],
  },
  {
    id: 'adv-07',
    title: 'A human edited inside the lock; incoming edits elsewhere',
    category: 'human-lock',
    base: `# Pricing\n\n## Promise\n\n<!-- human:lock -->\nSelf-hosting stays free.\n<!-- /human:lock -->\n\n## Tiers\n\nSolo is $12/mo.\n`,
    current: `# Pricing\n\n## Promise\n\n<!-- human:lock -->\nSelf-hosting stays free forever, with every feature.\n<!-- /human:lock -->\n\n## Tiers\n\nSolo is $12/mo.\n`,
    incoming: `# Pricing\n\n## Promise\n\n<!-- human:lock -->\nSelf-hosting stays free.\n<!-- /human:lock -->\n\n## Tiers\n\nSolo is $12/mo or $99/yr.\n`,
    expect: 'clean',
    mustContain: ['with every feature.', '$99/yr'],
  },
  {
    id: 'adv-08',
    title: 'Incoming renames a heading; current deleted that section',
    category: 'structure',
    base: ARCH,
    current: ARCH.replace('## Open Questions\n\n- Do we need offline maps?\n', ''),
    incoming: ARCH.replace('## Open Questions', '## Open Questions (Q1)').replace('- Do we need offline maps?', '- Do we need offline maps? Asked by two pilots.'),
    expect: 'conflict',
    expectReason: 'overlapping_section_edit',
  },
  {
    id: 'adv-09',
    title: 'Both agents add the identical new section',
    category: 'structure',
    base: ARCH,
    current: `${ARCH}\n## License\n\nApache-2.0.\n`,
    incoming: `${ARCH}\n## License\n\nApache-2.0.\n`,
    expect: 'clean',
    mustContain: ['## License'],
  },
  {
    id: 'adv-10',
    title: 'Long section: incoming edits first and last lines, current edits the middle',
    category: 'same-section',
    base: `# Ops\n\n## Checklist\n\n1. Check disk space.\n2. Check backups ran.\n3. Check error rate.\n4. Check queue depth.\n5. Check certificate expiry.\n6. Post status in #ops.\n`,
    current: `# Ops\n\n## Checklist\n\n1. Check disk space.\n2. Check backups ran.\n3. Check error rate is under 1%.\n4. Check queue depth.\n5. Check certificate expiry.\n6. Post status in #ops.\n`,
    incoming: `# Ops\n\n## Checklist\n\n1. Check disk space on every node.\n2. Check backups ran.\n3. Check error rate.\n4. Check queue depth.\n5. Check certificate expiry.\n6. Post status in #ops-daily.\n`,
    expect: 'clean',
    mustContain: ['on every node', 'under 1%', '#ops-daily'],
  },
];
