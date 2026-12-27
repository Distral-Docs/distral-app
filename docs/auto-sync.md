# Automatic Distral Docs Sync

Distral Docs keeps knowledge pages current without requiring users to type `@distral document this` after every change by combining three deterministic layers:

## 1. Tracked Code Mapping (`code_paths` + `find_affected_pages`)

Add optional `code_paths` globs to any canonical page (via the **Tracked code** field in the Page Editor inspector, `create_page` / `update_page` MCP tools, or REST `POST/PUT /api/page`):

```yaml
code_paths:
  - "distral-cloud:infra/tenant-host/**"
  - "src/auth/**"
```

- Patterns support `*`, `**`, `**/`, `?`, and an optional `repo:` prefix (matching either `repo` or `org/repo`).
- `find_affected_pages` (MCP) and `POST /api/sync/affected` (REST) match `code_paths` globs deterministically first and optionally fall back to hybrid search on path/repo terms.
- Active, non-superseded pages with matching `code_paths` are returned along with the workspace's `auto_sync_mode`.

## 2. Deterministic Agent `Stop` Hook (Plugins)

Both the Antigravity (`plugins/antigravity/hooks.json`) and Claude Code (`plugins/distral-docs/hooks/hooks.json`) plugins ship `hooks/distral-sync-hook.mjs`.

Right before a turn ends, the hook exits silently (`{}`) unless:
1. The turn completed normally (`NO_TOOL_CALL`, not canceled or already inside a continuation loop).
2. The turn edited files, committed, or opened a PR — and did **not** already call a Distral write tool (`update_page`, `create_page`, `propose_change`, `ingest_observation`, `capture_brainstorm`).
3. It has not already prompted for the exact same commit + dirty file set.
4. When `DISTRAL_URL` and `DISTRAL_TOKEN` are set, `POST /api/sync/affected` confirms `auto_sync_mode !== "off"` and returns at least one matching page.

Set `DISTRAL_AUTO_SYNC=off` in your environment to disable the hook locally.

## 3. GitHub Action on PR Merge or Preview (`actions/sync-docs`)

The fastest way for any team to set up Layer 3 is right inside Distral Docs: open **Connect AI → GitHub PR sync**. It shows current `code_paths` coverage, lets admins mint a `GitHub Actions · distral-sync` token in one click, and generates either a ready-to-run `gh` CLI command (sets `DISTRAL_URL`, `DISTRAL_TOKEN`, and writes `.github/workflows/distral-sync.yml`) or the raw workflow YAML. Choose **Written update** there for `mode: rewrite`: the command also sets the model's name and asks you for its key, which goes to GitHub and never to Distral Docs.

To configure manually, add a workflow in any repository:

```yaml
name: Sync Distral Docs
on:
  pull_request:
    types: [closed]

jobs:
  sync:
    if: github.event.pull_request.merged == true
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 2
      - uses: Distral-Docs/distral-app/actions/sync-docs@main
        with:
          distral-url: ${{ vars.DISTRAL_URL }}
          distral-token: ${{ secrets.DISTRAL_TOKEN }}
          pr-number: ${{ github.event.pull_request.number }}
          pr-title: ${{ github.event.pull_request.title }}
          pr-url: ${{ github.event.pull_request.html_url }}
          mode: comment # "propose", "pr-comment", or "summary-only"
```

- `mode: comment` (default for `auto`) posts one idempotent review thread per affected page notifying watchers.
- `mode: propose` stages one idempotent change proposal per affected page with structured PR/commit `sources`.
- `mode: pr-comment` posts or updates one sticky PR preview comment (`<!-- distral-docs-sync -->`) using `github-token: ${{ secrets.GITHUB_TOKEN }}` before merge.
- `mode: summary-only` writes outputs and the Actions step summary without modifying Distral Docs or GitHub comments.
- `include-search-fallback: auto` *(default)* automatically falls back to hybrid search when a workspace has `0` pages with `code_paths` mapped, then switches to strict deterministic matching once any page declares `code_paths`. Every run also appends a Markdown summary table to `$GITHUB_STEP_SUMMARY`.

## Workspace Policy (`auto_sync_mode`)

Admins can configure `_schema/workspace-policy.yaml` (or via **Connect AI → Auto-sync mode**, calling `PUT /api/admin/sync-policy`):

- `direct_when_in_scope` *(default)* — update matching pages directly via `coding-agent-docs` / `user_directed` when docs are in scope, and propose otherwise.
- `propose` — always stage proposals for human review.
- `off` — disable `Stop` hook nudges and GitHub Action writes.
