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
          mode: comment # "propose", "rewrite", "pr-comment", or "summary-only"
```

- `mode: comment` (default for `auto`) posts one idempotent review thread per affected page notifying watchers.
- `mode: propose` stages one idempotent change proposal per affected page: the page with a note at the end that asks for a review, and structured PR/commit `sources`.
- `mode: rewrite` stages the finished update of each affected page, written by a model you configure. See [Full rewrites](#full-rewrites-mode-rewrite).
- `mode: pr-comment` posts or updates one sticky PR preview comment (`<!-- distral-docs-sync -->`) using `github-token: ${{ secrets.GITHUB_TOKEN }}` before merge.
- `mode: summary-only` writes outputs and the Actions step summary without modifying Distral Docs or GitHub comments.
- `include-search-fallback: auto` *(default)* automatically falls back to hybrid search when a workspace has `0` pages with `code_paths` mapped, then switches to strict deterministic matching once any page declares `code_paths`. Every run also appends a Markdown summary table to `$GITHUB_STEP_SUMMARY`.

The Action compares the commits of the push or pull request it runs for, however it was merged. To compare with another commit, set `base-sha`.

### Full rewrites (`mode: rewrite`)

`rewrite` reads the code change and each affected page, and proposes the page with everything the change made wrong put right. A person approves it in **Review & Activity**, like any other proposal. It never saves a page itself.

It needs a model. The Action calls the provider you choose with your own key, straight from GitHub's runner. Your code goes to that provider and not to Distral, which only receives the finished page and the lines quoted as proof.

```yaml
name: Update Distral Docs
on:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  update:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 2
      - uses: Distral-Docs/distral-app/actions/sync-docs@main
        with:
          distral-url: ${{ vars.DISTRAL_URL }}
          distral-token: ${{ secrets.DISTRAL_TOKEN }}
          mode: rewrite
          model-provider: anthropic # or openai_compatible, gemini, ollama
          model: ${{ vars.DOCS_MODEL }} # the model id at that provider
          model-api-key: ${{ secrets.DOCS_MODEL_KEY }}
```

Run it on `push` to your main branch, as above. GitHub gives no secrets to a pull request from a fork, not even once it's merged, and a push covers those merges too. The Action finds the pull request's number and title in the merge commit. Don't use `pull_request_target`: it would hand your keys to code nobody has reviewed. The step holds two secrets, so consider pinning the Action to a commit instead of `@main`.

| Input | Default | What it does |
| --- | --- | --- |
| `model-provider` | | `anthropic`, `openai_compatible`, `gemini` or `ollama` |
| `model` | | The model id at that provider |
| `model-api-key` | | Your key, from a repository secret. A model you host may not need one |
| `model-base-url` | the provider's own | A gateway, or a model on your network. It must use `https`, except for `ollama` and `localhost` |
| `max-pages` | `5` | Pages one run may rewrite. The rest get a comment |
| `max-input-chars` | `120000` | How much code and documentation one request may carry |
| `propose-untracked` | `false` | Also suggest a page for each new source file that no page tracks, up to three a run. Works in `propose` and `rewrite` |

#### How a page gets written

1. **Gather.** The diff, the changed files as they are now (whole when short, otherwise the parts around the change), other places that use the changed names, the page, and up to three pages it links to. Files the page tracks come first and tests last.
2. **Draft.** The model answers with passages to replace, not with a page. Whatever it doesn't name stays as it is, byte for byte.
3. **Check by rule.** Each edit must fit exactly one passage outside `distral:lock` blocks and quote code that is really in the file it names. It may not use a name, link or page that is in neither the page nor the code, and it may not add HTML, images or comments.
4. **Check by model.** A second request compares each remaining edit with the code, and reads the page again for anything that was missed. Edits the code contradicts or doesn't show are thrown out.
5. **Fix once.** What failed or was missed goes back one time, and the new edits pass the same two checks.

The proposal comes with a comment that lists each change with the file, line and code behind it. Below that is what nobody could confirm: a locked block that is now wrong, a value the code doesn't show, a removed name the page still uses. Those passages are left as they were.

Other outcomes:

- **The page is still true.** Nothing is posted. The run's summary says `still_accurate`.
- **All the code a page tracks is gone.** The proposal puts a notice at the top, and the reviewer decides whether to archive the page.
- **Part of the change is too long to read, or the model fails.** The page gets the same comment as in `comment` mode, so nothing is missed quietly. A wrong key fails the run.
- **New code that no page tracks.** The run's summary lists it. `rewrite` doesn't start new pages.
- **A re-run.** A page that already has a proposal for this change is skipped, also when the proposal was declined.

#### Cost

A page takes one request when nothing is wrong, two in the usual case and four at most. Each carries up to `max-input-chars` characters, about 30,000 tokens at the default. The run's summary shows the tokens used. To spend less, lower `max-pages` or `max-input-chars`, or add a `paths` filter to the workflow.

#### What to know about safety

Pull request titles, code comments and pages are written by many people, and any of them can hold text aimed at the model. The model has no tools and sees no secrets, its answer can only name edits to the one page, and a person approves the result. Files that usually hold credentials (`.env`, keys) are never read, and strings that look like keys are blanked before anything is sent. That is a safety net and no replacement for a secret scanner.

How well this works is measured in [evaluation.md](evaluation.md#rewriting-pages-after-a-code-change-mode-rewrite).

## Workspace Policy (`auto_sync_mode`)

Admins can configure `_schema/workspace-policy.yaml` (or via **Connect AI → Auto-sync mode**, calling `PUT /api/admin/sync-policy`):

- `direct_when_in_scope` *(default)* — update matching pages directly via `coding-agent-docs` / `user_directed` when docs are in scope, and propose otherwise.
- `propose` — always stage proposals for human review.
- `off` — disable `Stop` hook nudges and GitHub Action writes.
