# Ontology-Level SCM & CI Sync (GitHub, GitLab & Jenkins)

Distral Docs exposes a single provider-neutral sync engine (`ChangeSyncService`) that keeps canonical documentation and structured knowledge aligned across **GitHub**, **GitLab (Cloud & self-hosted)**, and **Jenkins / CI pipelines**—with no external SaaS dependency required for VPC or regulated environments.

## How ontology-level sync works

Every incoming change event goes through four stages:

1. **Direct `code_paths` + 1-hop ontology blast radius (`findAffectedPages`)**:
   - Matches changed files against frontmatter `code_paths` globs.
   - Follows incoming typed ontology relations (`rel:*`, e.g., `depends_on`, `part_of`, `documents`) one hop from matched pages so downstream runbooks and specs are flagged automatically. Disable with `include_ontology_relations: false`.
2. **Deterministic config & CI fact extraction (`config-extractor.ts`)**:
   - Parses added lines in `.env*` (redacting secret/token/password keys and known credential prefixes), `package.json` (`version`, `engines.node`), `Dockerfile*` (`FROM`), `wrangler.jsonc`/`wrangler.toml` (`compatibility_date`), and allowlisted YAML/TOML/HCL/CI scalar keys (`image`, `port`, `timeout`, `replicas`, `memory`, `cpu`, `min_instances`, `max_instances`, `node_version`, `runtime`, `region`, `schedule`).
3. **Knowledge Reconciliation (`ReconciliationPipeline`)**:
   - Ingests extracted config claims and CI deployment facts (`deployed_version`, `ci_build_status`, explicit `ci.claims`) into `state.db` with idempotency keys and provenance.
   - Competing values on single-valued predicates automatically create structured reconciliation conflicts, passed into both LLM drafting and review comments.
4. **Lock-safe proposals or deterministic review comments**:
   - **Open PR / MR (`pull_request` / `merge_request`, `merged: false`):** Read-only check returning a check summary and idempotent PR/MR comment (`<!-- distral-docs-sync -->`) showing both `code_paths` and `relation → via_page` hits.
   - **Merged PR/MR, default-branch push, or CI build/deploy:** When `LLM_ASSIST_ENABLED=true` and file diffs are present, calls `LlmAssistProvider.draftDocUpdateFromDiff()` with `ontologyContext` (page type, properties, relations, `required_sections`, indirect relation source, and detected conflicts) to stage a reviewable `pending_review` **Proposal**. Every draft is verified with `validateHumanLocksPreserved`; lock violations, LLM errors, or disabled LLM fall back cleanly to an idempotent review comment (`<!-- distral-github-sync:<ref> -->`).

## Provider setup

### 1. GitHub App
- Distral Cloud hub: see [distral-cloud/docs/github-app.md](../../distral-cloud/docs/github-app.md)
- Self-hosted (`POST /webhooks/github`): see [github-app.md](github-app.md)

### 2. GitLab (Cloud & self-hosted) — `POST /webhooks/gitlab`
Configure a Project or Group Webhook in GitLab:
- **URL:** `https://<your-distral-host>/webhooks/gitlab`
- **Secret token:** random secret (16+ chars) matching `GITLAB_WEBHOOK_SECRET`
- **Triggers:** `Push events`, `Merge request events`

Set environment variables on Distral Docs:

```bash
GITLAB_BASE_URL=https://gitlab.example.com   # defaults to https://gitlab.com
GITLAB_ACCESS_TOKEN=glpat-...                # read_api + api scope for MR diffs & notes
GITLAB_WEBHOOK_SECRET=your-random-secret-16+
```

### 3. Jenkins / CI pipelines — `POST /api/sync/ci-event`
Create a Distral PAT with `knowledge:read` and `knowledge:write`, store it as a Jenkins Secret Text credential (`distral-pat`), and post from your `Jenkinsfile`:

```groovy
post {
  success {
    withCredentials([string(credentialsId: 'distral-pat', variable: 'DISTRAL_TOKEN')]) {
      sh '''
        curl -fsS -X POST "$DISTRAL_URL/api/sync/ci-event" \
          -H "Authorization: Bearer $DISTRAL_TOKEN" \
          -H "Content-Type: application/json" \
          -d "{
            \"provider\": \"jenkins\",
            \"repo\": \"acme/auth\",
            \"branch\": \"$BRANCH_NAME\",
            \"commit_sha\": \"$GIT_COMMIT\",
            \"ci\": {
              \"pipeline_name\": \"$JOB_NAME\",
              \"build_number\": \"$BUILD_NUMBER\",
              \"build_url\": \"$BUILD_URL\",
              \"status\": \"success\",
              \"environment\": \"production\",
              \"version\": \"$APP_VERSION\",
              \"entity_name\": \"Auth Service\"
            }
          }"
      '''
    }
  }
}
```

Include optional `files: [{ path, status, patch }]` to also trigger `code_paths` + 1-hop ontology blast radius and config claim extraction, or explicit `ci.claims: [{ entity, predicate, value, scope }]`.

### 4. Generic endpoint — `POST /api/sync/change-event`
Provider-neutral superset of `POST /api/sync/github-event` accepting `provider` (`github`, `gitlab`, `jenkins`, `ci`), `event` (`push`, `pull_request`, `merge_request`, `ci_build`, `ci_deploy`), `files`, and optional `ci`. Accepts either a Distral session/PAT or an upstream OIDC sync JWT (`distral-sync+jwt`, strictly `proposeOnly: true`).
