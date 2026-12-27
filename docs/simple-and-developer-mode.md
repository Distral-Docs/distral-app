# Simple mode and Developer mode

Status: **Implemented** (toggle in the account menu, per-user localStorage persistence, Cloud and read-only demo default to Simple mode, self-hosted defaults to Developer mode).

Distral serves both engineers and non-technical readers in the same workspace. A per-user **Developer mode** toggle keeps everyday reading, editing, and AI-assistant setup calm and jargon-free while keeping every Git, Markdown, and MCP detail one switch away for technical users.

## Core rules

1. **Per-user preference, not workspace-wide.** An engineer and a non-technical teammate can share one workspace and see the same pages—one sees commit SHAs and MCP configs, the other sees a simple wiki.
2. **Presentation only.** The toggle never hides capabilities or changes permissions. Simple mode still gives full access to version restore, AI connections, review queues, citations, and section locks—it only swaps copy and collapses technical panels.
3. **Safe defaults.** Default to **Simple mode** (Developer mode off) on managed cloud workspaces (`cloud.distral.app`). Self-hosted instances may default to Developer mode on or ask during first-run setup.
4. **No data model change.** Store the preference per signed-in user (falling back to local browser storage for unauthenticated read-only previews). All underlying pages, locks, provenance, and Git history stay identical.

## UI copy and surface mapping

| Surface | Simple mode (default on Cloud) | Developer mode (on) |
| --- | --- | --- |
| Page history | **Version history** (time, person or AI name, **Restore**) | Commit SHA, Git diff view, author/agent metadata |
| Editor & source | Clean rich editing view | Raw Markdown toggle, frontmatter inspector, `<!-- human:lock -->` badges |
| AI connections | **Connect ChatGPT / Claude / Gemini** buttons | Streamable HTTP MCP URL (`mcp.distral.app`), OAuth 2.1 details, PAT tokens, JSON config snippets |
| Review workflow | **Needs review** / **Suggested edits** | Proposals queue, base-SHA / conflict status, merge state |
| Sources & links | Footnote links and **Related pages** | Source IDs, ontology relation types, Knowledge Graph explorer |
| Section locks | **Lock section** (padlock icon) | Raw lock marker and policy indicator |
| Freshness | **Verified** / **Needs review** with date | `verified_at`, `verified_by`, `review_interval_days`, freshness state enum |

## Scope and rollout

1. **Settings toggle:** Add a **Developer mode** switch in the user profile menu (and Settings page), persisting per user.
2. **Copy helper:** Centralize Simple vs. Developer labels in `@distral/shared` or a lightweight UI copy map so page headers, Activity inbox, and settings stay consistent.
3. **Collapsible panels:** Hide raw frontmatter, commit SHAs, source IDs, JSON snippets, and relation-type badges when Developer mode is off; keep the primary actions (Edit, Restore, Verify, Lock section, Connect AI) visible in both modes.
4. **Onboarding copy:** Lead the Cloud sign-in and first-run screens with Simple mode language—no Git, MCP, YAML, or SHA terminology required to create a workspace and connect ChatGPT, Claude, or Gemini.
5. **Docs & README alignment:** Keep user-facing Cloud help docs aligned with Simple mode labels, linking technical guides (MCP setup, Git sync, ontology, freshness) under a "For developers" section.
