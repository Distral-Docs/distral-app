#!/usr/bin/env node
// Pre-seeds a read-only live preview DATA_DIR (repo/, index.db, state.db) using @distral/core.
// Usage: node deploy/demo/seed-demo.mjs [dataDir]
import path from 'node:path';
import fs from 'node:fs';
import {
  AuditStore,
  CommentService,
  GitKnowledgeStore,
  KnowledgeService,
  LlmAssistProvider,
  ProposalService,
  SqliteSearchIndex,
  openStateDb,
} from '../../packages/core/dist/index.js';

const dataDir = path.resolve(process.argv[2] ?? process.env.DATA_DIR ?? './data');
fs.mkdirSync(dataDir, { recursive: true });

const repoDir = path.join(dataDir, 'repo');
const indexDbPath = path.join(dataDir, 'index.db');
const stateDbPath = path.join(dataDir, 'state.db');

const gitStore = new GitKnowledgeStore(repoDir);
const searchIndex = new SqliteSearchIndex(indexDbPath);
const stateDb = openStateDb(stateDbPath);
const auditStore = new AuditStore(stateDb);
const knowledge = new KnowledgeService({
  store: gitStore,
  index: searchIndex,
  audit: auditStore,
  assetStagingDir: path.join(dataDir, 'asset-staging'),
  publicBaseUrl: 'https://demo.distral.app',
});
await knowledge.init();

const assist = new LlmAssistProvider({
  enabled: false,
  provider: 'none',
  maxInputChars: 24000,
});
const proposals = new ProposalService({ db: stateDb, knowledge, assist });
proposals.init();

const comments = new CommentService({ db: stateDb, knowledge });
comments.init();

const humanOwner = {
  subject: 'maya.chen',
  clientId: 'distral-demo-seed',
  scopes: ['knowledge:read', 'knowledge:write', 'admin'],
  workspaces: ['*'],
  authType: 'oauth',
  actorType: 'human',
  role: 'owner',
};

const agentAuthor = {
  subject: 'claude-code',
  clientId: 'distral-demo-seed',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['*'],
  authType: 'oauth',
  actorType: 'agent',
  role: 'editor',
};

const basis = (summary) => ({
  mode: 'user_directed',
  user_intent_summary: summary,
});

async function ensurePage(input, { replaceBootstrap = false } = {}) {
  try {
    return await knowledge.createPage(humanOwner, {
      actor: 'maya.chen',
      client: 'demo-seed',
      authorization_basis: basis(`Seed demo page: ${input.title}`),
      ...input,
    });
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'REVISION_CONFLICT') {
      const existing = await knowledge.readPage(humanOwner, { page_path: input.page_path });
      if (replaceBootstrap && existing.frontmatter.last_modified_by?.client === 'distral-bootstrap') {
        return knowledge.updatePage(humanOwner, {
          page_path: input.page_path,
          expected_revision: existing.revision,
          title: input.title,
          page_type: input.page_type,
          tags: input.tags,
          content_markdown: input.content_markdown,
          actor: 'maya.chen',
          client: 'demo-seed',
          authorization_basis: basis(`Seed demo page: ${input.title}`),
          change_summary: `Replace bootstrap index with ${input.title}`,
        });
      }
      return existing;
    }
    throw err;
  }
}

try {
  // 1. Root index / guided tour
  await ensurePage({
    page_path: 'wiki/index.md',
    page_id: 'dst_demo_index',
    title: 'Welcome to Acme Robotics Knowledge Base',
    workspace: 'default',
    page_type: 'index',
    tags: ['welcome', 'demo'],
    content_markdown: `# Welcome to Acme Robotics Knowledge Base

This is a **read-only live preview** of [Distral Docs](https://distral.app), pre-populated with two spaces for a fictional robotics team:

- **Engineering** (\`wiki/engineering/\`): internal architecture notes, accepted decisions with locked human sections, deployment runbooks, and onboarding guides.
- **Docs** (\`wiki/docs/\`): developer-facing API reference, webhook integration guides, and release changelog.

## Things to try

1. **Switch between Simple and Developer mode** using the toggle in the bottom-left sidebar. Simple mode hides Git paths, commit SHAs, ontology relation syntax, and MCP plumbing so non-technical teammates get a calm wiki.
2. **Inspect version history** on [[wiki/engineering/architecture-overview.md|Architecture overview]] or [[wiki/docs/api-overview.md|REST & MCP API overview]] to browse real Git commit diffs.
3. **Review a pending AI proposal** in **Review & Activity** — an assistant suggested an update to the [[wiki/engineering/onboarding-checklist.md|Onboarding checklist]].
4. **Open the Knowledge Graph** to explore typed ontology links between decisions, architecture, guides, and runbooks.
5. **Query this demo over MCP** (read-only, no authentication needed) by pointing an MCP client at \`https://demo.distral.app/mcp\`.

> Every page here lives as plain Markdown in Git with a rebuildable SQLite FTS5 search index.`,
  }, { replaceBootstrap: true });

  // 2. Decision page first so typed relations (`decided_in`) resolve cleanly
  await ensurePage({
    page_path: 'wiki/engineering/decision-authentication.md',
    page_id: 'dst_eng_decision_auth',
    title: 'Decision: OAuth 2.1 with PKCE for Operator Console',
    workspace: 'engineering',
    page_type: 'decision',
    tags: ['decision', 'security', 'auth'],
    properties: {
      decision_status: 'accepted',
      decided_on: '2026-11-18',
      owner: 'maya.chen',
    },
    sources: [
      {
        type: 'linear_issue',
        ref: 'ENG-142',
        title: 'Replace legacy static API keys with OAuth 2.1 + PKCE',
        url: 'https://linear.app/acme/issue/ENG-142',
      },
      {
        type: 'pr',
        ref: '#384',
        title: 'feat(auth): enforce PKCE S256 and rotating refresh tokens',
      },
    ],
    superseded_decisions: [
      {
        date: '2026-11-18',
        replaced: 'Long-lived shared API keys for operator CLI and console',
        with: 'OAuth 2.1 Authorization Code + PKCE (S256) with 15-minute access tokens',
        rationale: 'Shared keys were difficult to rotate and lacked per-operator audit attribution.',
      },
    ],
    content_markdown: `# Decision: OAuth 2.1 with PKCE for Operator Console

## Context

Operators and field engineers need secure access to the Fleet Console and CLI tools without juggling static bearer keys across laptops and tablets.

## Decision

The operator console and CLI authenticate via **OAuth 2.1 Authorization Code + PKCE (\`S256\`)** against our corporate identity provider.

- Access tokens expire after **15 minutes**.
- Refresh tokens rotate on every use with reuse detection that revokes the entire token family.
- Headless CI jobs use scoped service tokens limited to specific fleet namespaces.

<!-- human:lock -->
## Security invariant (human-locked)

Never weaken PKCE (\`S256\`) or allow static long-lived secrets in browser sessions. Any change to token lifetime above 30 minutes requires Security Review sign-off from the platform lead.
<!-- /human:lock -->

## Consequences

- Per-operator audit logs record who issued every fleet command.
- Automated assistants cannot silently overwrite the locked security invariant above; edits touching it become reviewable proposals.`,
  });

  // 3. Architecture overview (with Mermaid diagram, typed relations, and a 2nd revision commit!)
  const archV1 = await ensurePage({
    page_path: 'wiki/engineering/architecture-overview.md',
    page_id: 'dst_eng_arch_overview',
    title: 'Architecture overview',
    workspace: 'engineering',
    page_type: 'architecture',
    tags: ['architecture', 'fleet', 'telemetry'],
    properties: {
      system: 'acme-fleet-platform',
    },
    relations: [
      { rel: 'decided_in', to: 'wiki/engineering/decision-authentication.md' },
    ],
    sources: [
      {
        type: 'linear_issue',
        ref: 'ENG-101',
        title: 'Fleet platform v2 architecture baseline',
      },
      {
        type: 'pr',
        ref: '#412',
        title: 'perf(telemetry): batch MQTT sensor writes into 1m aggregates',
      },
    ],
    content_markdown: `# Architecture overview

Acme Robotics operates three core services inside a single private VPC:

\`\`\`mermaid
flowchart LR
  Robot["Field Robots (MQTT/TLS)"] --> Ingest["Telemetry Pipeline"]
  Ingest --> TSDB["Time-Series Store"]
  Console["Operator Console"] --> Fleet["Fleet Service (gRPC)"]
  Fleet --> PG["PostgreSQL"]
  Fleet --> Ingest
\`\`\`

## Core services

1. **Fleet Service**: tracks each robot's mission state, battery health, and job queue. PostgreSQL is the system of record.
2. **Telemetry Pipeline**: consumes sensor frames over MQTT/TLS and emits five-minute rollups to the time-series store.
3. **Operator Console**: browser app authenticating operators via [[wiki/engineering/decision-authentication.md|OAuth 2.1 with PKCE]].

## Network boundaries

Services communicate internally over mutual-TLS gRPC. Only the Operator Console and public webhook ingress sit behind the edge proxy.`,
  });

  // Second commit on Architecture overview so Version history shows a real diff!
  await knowledge.updatePage(humanOwner, {
    page_path: 'wiki/engineering/architecture-overview.md',
    expected_revision: archV1.revision,
    actor: 'maya.chen',
    client: 'demo-seed',
    authorization_basis: basis('Update telemetry rollup interval from 5m to 1m'),
    change_summary: 'Tighten telemetry aggregation interval from 5m to 1m',
    content_markdown: `# Architecture overview

Acme Robotics operates three core services inside a single private VPC:

\`\`\`mermaid
flowchart LR
  Robot["Field Robots (MQTT/TLS)"] --> Ingest["Telemetry Pipeline"]
  Ingest --> TSDB["Time-Series Store"]
  Console["Operator Console"] --> Fleet["Fleet Service (gRPC)"]
  Fleet --> PG["PostgreSQL"]
  Fleet --> Ingest
\`\`\`

## Core services

1. **Fleet Service**: tracks each robot's mission state, battery health, and job queue. PostgreSQL is the system of record.
2. **Telemetry Pipeline**: consumes sensor frames over MQTT/TLS and emits **one-minute rollups** to the time-series store (reduced from five-minute rollups in PR #412).
3. **Operator Console**: browser app authenticating operators via [[wiki/engineering/decision-authentication.md|OAuth 2.1 with PKCE]].

## Network boundaries

Services communicate internally over mutual-TLS gRPC. Only the Operator Console and public webhook ingress sit behind the edge proxy.

## Reliability notes

- Mission dispatch is idempotent on \`job_id\`.
- Telemetry buffers up to 20 minutes locally on each robot if cellular uplink drops.`,
  });

  // 4. Deployment runbook
  await ensurePage({
    page_path: 'wiki/engineering/deployment-runbook.md',
    page_id: 'dst_eng_deploy_runbook',
    title: 'Deployment runbook',
    workspace: 'engineering',
    page_type: 'runbook',
    tags: ['runbook', 'operations', 'deploys'],
    properties: {
      service: 'fleet-service',
      severity: 'high',
    },
    relations: [
      { rel: 'documents', to: 'wiki/engineering/architecture-overview.md' },
    ],
    content_markdown: `# Deployment runbook

## Standard rollout

1. Merge to \`main\` after CI passes and container images are signed.
2. Tag the release (\`vX.Y.Z\`); staging deploys automatically.
3. Verify error rate (< 0.1%) and p95 dispatch latency (< 120 ms) for 15 minutes in staging.
4. Promote the exact image digest to production.

## Rollback procedure

1. Select the previous healthy digest in the release console and click **Promote**.
2. Watch active robot heartbeats and webhook delivery latency for 10 minutes.
3. If a migration shipped with the release, run the down migration only after traffic is healthy on the rolled-back binary.
4. Post a summary in \`#incidents\` and link the follow-up ticket.`,
  });

  // 5. Onboarding checklist (intentionally left unverified so Freshness shows an active/unverified page)
  const onboarding = await ensurePage({
    page_path: 'wiki/engineering/onboarding-checklist.md',
    page_id: 'dst_eng_onboarding',
    title: 'Onboarding checklist',
    workspace: 'engineering',
    page_type: 'guide',
    tags: ['onboarding', 'guide'],
    relations: [
      { rel: 'documents', to: 'wiki/engineering/architecture-overview.md' },
    ],
    content_markdown: `# Onboarding checklist

## Day 1

- Request access to GitHub, the Fleet Console, and the issue tracker.
- Read [[wiki/engineering/architecture-overview.md|Architecture overview]] and [[wiki/engineering/decision-authentication.md|Decision: Authentication]].
- Run the local simulator against a test telemetry stream.

## Week 1

- Pair with your buddy on a small bug fix and ship it via the [[wiki/engineering/deployment-runbook.md|Deployment runbook]].
- Shadow one on-call rotation and review the webhook troubleshooting section.`,
  });

  // 6. Developer Docs: API Overview (with 2nd commit for diff history)
  const apiV1 = await ensurePage({
    page_path: 'wiki/docs/api-overview.md',
    page_id: 'dst_docs_api_overview',
    title: 'REST & MCP API overview',
    workspace: 'docs',
    page_type: 'reference',
    tags: ['api', 'reference', 'mcp'],
    relations: [
      { rel: 'documents', to: 'wiki/engineering/decision-authentication.md' },
    ],
    sources: [
      {
        type: 'url',
        ref: 'https://api.acme-robotics.example/v2/openapi.json',
        title: 'Fleet API v2 OpenAPI specification',
        url: 'https://api.acme-robotics.example/v2/openapi.json',
      },
    ],
    content_markdown: `# REST & MCP API overview

All API endpoints require HTTPS and authenticate with OAuth 2.1 Bearer tokens (see [[wiki/engineering/decision-authentication.md|Decision: Authentication]]).

## Core endpoints

| Method | Path | Description |
| --- | --- | --- |
| \`GET\` | \`/v2/robots\` | List robots visible to your workspace |
| \`POST\` | \`/v2/jobs\` | Enqueue an idempotent fleet job |
| \`GET\` | \`/v2/jobs/:id\` | Fetch current job status and telemetry summary |

## Error format

\`\`\`json
{
  "code": "REVISION_CONFLICT",
  "message": "The resource changed since it was last read."
}
\`\`\``,
  });

  await knowledge.updatePage(humanOwner, {
    page_path: 'wiki/docs/api-overview.md',
    expected_revision: apiV1.revision,
    actor: 'maya.chen',
    client: 'demo-seed',
    authorization_basis: basis('Add MCP endpoint and rate-limit error code to API overview'),
    change_summary: 'Document /mcp endpoint and RATE_LIMITED status code',
    content_markdown: `# REST & MCP API overview

All API endpoints require HTTPS and authenticate with OAuth 2.1 Bearer tokens (see [[wiki/engineering/decision-authentication.md|Decision: Authentication]]).

## Core endpoints

| Method | Path | Description |
| --- | --- | --- |
| \`GET\` | \`/v2/robots\` | List robots visible to your workspace |
| \`POST\` | \`/v2/jobs\` | Enqueue an idempotent fleet job |
| \`GET\` | \`/v2/jobs/:id\` | Fetch current job status and telemetry summary |
| \`POST\` | \`/mcp\` | Streamable HTTP MCP server for AI assistants |

## Error format

\`\`\`json
{
  "code": "REVISION_CONFLICT",
  "message": "The resource changed since it was last read."
}
\`\`\`

| HTTP Status | Code | Meaning |
| --- | --- | --- |
| \`401\` | \`UNAUTHORIZED\` | Missing or expired Bearer token |
| \`409\` | \`REVISION_CONFLICT\` | Optimistic concurrency mismatch; re-read and retry |
| \`429\` | \`RATE_LIMITED\` | Too many requests; honor \`Retry-After\` |`,
  });

  // 7. Developer Docs: Webhooks guide
  await ensurePage({
    page_path: 'wiki/docs/webhooks-guide.md',
    page_id: 'dst_docs_webhooks',
    title: 'Webhooks integration guide',
    workspace: 'docs',
    page_type: 'guide',
    tags: ['webhooks', 'api', 'guide'],
    relations: [
      { rel: 'documents', to: 'wiki/docs/api-overview.md' },
    ],
    content_markdown: `# Webhooks integration guide

Subscribe to fleet lifecycle events (\`job.started\`, \`job.completed\`, \`robot.offline\`) over HTTPS webhooks.

## Payload example

\`\`\`json
{
  "event_id": "evt_01JFK9Q81M",
  "type": "job.completed",
  "occurred_at": "2026-12-18T14:22:10Z",
  "data": {
    "job_id": "job_8831",
    "robot_id": "bot_west_04",
    "duration_seconds": 412
  }
}
\`\`\`

## Verifying signatures

Every request carries an \`X-Acme-Signature\` header containing an HMAC-SHA256 hex digest of the raw body computed with your endpoint's signing secret.

\`\`\`js
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifySignature(rawBody, header, secret) {
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(header ?? ''), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
\`\`\`

## Retry policy

Non-2xx responses retry with exponential backoff (10s, 1m, 10m, 1h) for up to 24 hours.`,
  });

  // 8. Developer Docs: Changelog
  await ensurePage({
    page_path: 'wiki/docs/changelog.md',
    page_id: 'dst_docs_changelog',
    title: 'Changelog',
    workspace: 'docs',
    page_type: 'note',
    tags: ['changelog', 'releases'],
    content_markdown: `# Changelog

## 2026-12-18 — v2.4.0

- Reduced telemetry pipeline rollups from 5 minutes to 1 minute (see [[wiki/engineering/architecture-overview.md|Architecture overview]]).
- Added Streamable HTTP \`/mcp\` endpoint documentation to [[wiki/docs/api-overview.md|REST & MCP API overview]].

## 2026-12-02 — v2.3.0

- Added HMAC-SHA256 webhook signature verification guide (see [[wiki/docs/webhooks-guide.md|Webhooks integration guide]]).
- Completed OAuth 2.1 + PKCE migration across Operator Console and CLI (see [[wiki/engineering/decision-authentication.md|Decision: Authentication]]).`,
  });

  // Human-verify selected pages so Freshness shows verified + unverified active states
  const toVerify = [
    'wiki/engineering/decision-authentication.md',
    'wiki/engineering/architecture-overview.md',
    'wiki/engineering/deployment-runbook.md',
    'wiki/docs/api-overview.md',
    'wiki/docs/webhooks-guide.md',
  ];
  for (const pagePath of toVerify) {
    const current = await knowledge.readPage(humanOwner, { page_path: pagePath });
    if (!current.frontmatter.verified_at) {
      await knowledge.verifyPage(humanOwner, {
        page_path: pagePath,
        expected_revision: current.revision,
        review_interval_days: 60,
        actor: 'maya.chen',
        client: 'demo-seed',
        authorization_basis: basis('Initial human verification for demo workspace'),
      });
    }
  }

  // Open proposal waiting for human review
  const existingProposals = proposals.listProposals(humanOwner, { status: 'pending_review' });
  if (!existingProposals.some((p) => p.target_path.includes('onboarding-checklist.md'))) {
    const currentOnboarding = await knowledge.readPage(humanOwner, { page_path: onboarding.page_path });
    await proposals.proposeChange(agentAuthor, {
      operation: 'update',
      page_path: onboarding.page_path,
      expected_revision: currentOnboarding.revision,
      actor: 'claude-code',
      client: 'demo-seed',
      authorization_basis: basis('Add Getting help and security contact section to onboarding checklist'),
      change_summary: 'Add Getting help section',
      decision_summary: 'Document where new engineers ask questions during Week 1',
      rationale: 'Three recent hires asked which Slack channel handles simulator issues.',
      content_markdown: `${currentOnboarding.content_markdown}

## Getting help

- Ask general engineering questions in \`#eng-help\`.
- Report credential or token questions to \`#security-ops\`.
- Check [[wiki/docs/webhooks-guide.md|Webhooks integration guide]] before opening a webhook support ticket.`,
    });
  }

  // Margin comments (one on engineering, one on docs)
  const archComments = comments.listComments(humanOwner, { page_path: 'wiki/engineering/architecture-overview.md' });
  if (archComments.length === 0) {
    await comments.createComment(humanOwner, {
      page_path: 'wiki/engineering/architecture-overview.md',
      section_heading: 'Reliability notes',
      body: 'Should we note the regional failover RTO target here once the Q1 game day wraps up?',
    });
  }

  const apiComments = comments.listComments(humanOwner, { page_path: 'wiki/docs/api-overview.md' });
  if (apiComments.length === 0) {
    await comments.createComment(humanOwner, {
      page_path: 'wiki/docs/api-overview.md',
      section_heading: 'Core endpoints',
      body: 'Confirmed `/v2/jobs/:id` includes `last_heartbeat_at` as of v2.4.0.',
      suggested_markdown: '| `GET` | `/v2/jobs/:id` | Fetch job status, telemetry summary, and `last_heartbeat_at` |',
    });
  }

  console.log(`Seeded Distral demo data directory at ${dataDir}`);
} finally {
  searchIndex.close();
  stateDb.close();
}
