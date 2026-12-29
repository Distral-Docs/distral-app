# GitHub App Integration

Distral Docs includes a native GitHub sync engine that watches repository and config changes, matches them against page frontmatter `code_paths`, and keeps documentation up to date without silent commits:

- **Open PRs (`opened`, `synchronize`, `reopened`):** Read-only check. Posts a **Distral Docs Sync** check run and an idempotent PR comment (`<!-- distral-docs-sync -->`) listing affected canonical pages.
- **Merged PRs (`closed` + `merged: true`) & default-branch pushes:**
  - When `LLM_ASSIST_ENABLED=true` and file diffs (`patch`) are present, drafts a Markdown update via `LlmAssistProvider.draftDocUpdateFromDiff` and stages a reviewable **Proposal** (`pending_review`) with structured PR/commit `sources`.
  - Every LLM draft is strictly checked with `validateHumanLocksPreserved`; any draft that modifies `<!-- distral:lock -->` or `<!-- human:lock -->` blocks is rejected and falls back cleanly.
  - When LLM assist is disabled, fails, or rejects a draft, posts an idempotent review comment (`<!-- distral-github-sync:<ref> -->`) listing changed files and matched `code_paths`.
- Respects `auto_sync_mode: 'off'` and filters lockfiles/build artifacts/noise files automatically.

## Two ways to connect

### 1. Distral Cloud (recommended for managed workspaces)
Install the central Distral Docs GitHub App from your Distral Cloud dashboard (`https://cloud.distral.app`). Cloud verifies webhook signatures, wakes hibernated workspaces if needed, and forwards events to `POST /w/<workspace>/api/sync/github-event` authenticated with a 60-second ES256 `distral-sync+jwt`.

### 2. Self-hosted GitHub App (`POST /webhooks/github`)
Create a GitHub App under **Settings → Developer settings → GitHub Apps**:

- **Webhook URL:** `https://<your-distral-host>/webhooks/github`
- **Webhook secret:** `openssl rand -hex 32`
- **Repository permissions:**
  - **Checks:** Read & write
  - **Contents:** Read-only
  - **Pull requests:** Read & write
- **Subscribe to events:** `Pull request`, `Push`

Set all three environment variables on your Distral server (use either `GITHUB_APP_PRIVATE_KEY` with `\n` escapes or `GITHUB_APP_PRIVATE_KEY_FILE`):

```bash
GITHUB_APP_ID=123456
GITHUB_APP_PRIVATE_KEY_FILE=/secrets/distral-github-app.pem
GITHUB_APP_WEBHOOK_SECRET=your-random-hex-secret
```

Optional: enable LLM-drafted proposals by setting `LLM_ASSIST_ENABLED=true`, `LLM_ASSIST_PROVIDER`, `LLM_ASSIST_MODEL`, and provider credentials (see `.env.example`).

## API reference: `POST /api/sync/github-event`

Accepts either:
- A standard Distral session / PAT with `knowledge:read` and `knowledge:write`, or
- An upstream OIDC sync JWT (`typ: distral-sync+jwt`, `scope: github_sync`, `aud: <OIDC_CLIENT_ID>`), which runs strictly with `proposeOnly: true`.

Request body:

```json
{
  "delivery_id": "optional-github-delivery-id",
  "event": "pull_request",
  "action": "closed",
  "merged": true,
  "repo": "acme/api",
  "branch": "main",
  "default_branch": "main",
  "commit_sha": "abc1234",
  "pr_number": 42,
  "pr_title": "Update session TTL",
  "pr_url": "https://github.com/acme/api/pull/42",
  "actor": "octocat",
  "files": [
    {
      "path": "src/config/auth.ts",
      "status": "modified",
      "patch": "@@ -1,2 +1,3 @@\n+export const SESSION_TTL = 3600;"
    }
  ]
}
```

Deliveries carrying a `delivery_id` are deduplicated in `state.db` (`github_sync_deliveries`).
