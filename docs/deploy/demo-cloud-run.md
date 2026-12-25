# Deploying the read-only demo preview (`demo.distral.app`) on Cloud Run

`demo.distral.app` is an always-free, read-only preview of Distral Docs (`READ_ONLY_DEMO=true`). Without signing up, visitors can browse sample **Engineering** (`wiki/engineering/`) and **Docs** (`wiki/docs/`) spaces, switch between Simple and Developer mode, inspect commit diffs and open proposals, and test read-only MCP calls at `https://demo.distral.app/mcp`.

Unlike [invite-only Managed Cloud](../deployment-and-oidc.md#managed-cloud), the demo never provisions a tenant. [`Dockerfile.demo`](../../Dockerfile.demo) bundles the sample Git repository (`/data/repo`) and prebuilt SQLite search index and state (`/data/index.db`, `/data/state.db`). It needs no external database or persistent volume. Each instance starts from the image; runtime changes are ephemeral.

Cloud Run can scale the preview to zero (`min-instances=0`), so the first visit after idle may take a few seconds. The demo is free to visitors; hosting costs depend on traffic and provider allowances.

## 1. Prerequisites

The `gateway-production` GitHub environment and GCP project (`distral-cloud`, region `us-central1`, Artifact Registry repo `distral`) are already documented in [gateway-cloud-run.md](./gateway-cloud-run.md).

## 2. Deploy via GitHub Actions

Run **Actions → Deploy demo preview** (`workflow_dispatch`). It:

1. Builds `Dockerfile.demo` (which runs `deploy/demo/seed-demo.mjs /data` at build time).
2. Pushes `us-central1-docker.pkg.dev/$PROJECT/$AR_REPO/distral-demo:sha-<commit>` and `:latest`.
3. Deploys Cloud Run service `demo-preview` with `READ_ONLY_DEMO=true`, `1 vCPU`, `512 MiB`, `min-instances=0`, `max-instances=2`.
4. Smoke-checks `/health`, `/api/tree`, `403` on `POST /api/page`, and read-only MCP `tools/list`.

## 3. Map `demo.distral.app` and Cloudflare DNS

Once `demo-preview` is healthy:

```bash
gcloud beta run domain-mappings create \
  --service=demo-preview \
  --domain=demo.distral.app \
  --region=us-central1 \
  --project=distral-cloud
```

In Cloudflare, add the `CNAME` record pointing `demo.distral.app` → `ghs.googlehosted.com`:

- Keep **DNS only** while Google provisions the managed TLS certificate.
- Once verified, switch to **Proxied** with SSL/TLS mode **Full (strict)**.
- Optionally bypass bot challenges on `/mcp` so MCP clients can test read-only queries without interruption.

## 4. Security invariants

- `READ_ONLY_DEMO=true` is enforced **server-side**:
  - The demo blocks API mutations with HTTP `403` (`READ_ONLY_DEMO`); `/api/auth/me` has its own handler for the demo identity.
  - `/api/admin/*` and `/api/shares*` return HTTP `403` even for `GET`.
  - `/oauth/*` routes return HTTP `403`.
  - `/mcp` requires no auth. Its [read-only allowlist](../../apps/server/src/mcp/server.ts) caps the demo at 14 built-in tools: `search_knowledge`, `read_page`, `list_pages`, `get_revision`, `get_schema`, `list_freshness`, `list_proposals`, `list_comments`, `list_trash`, `suggest_route`, `query_knowledge`, `explain_claim`, `extract_actions` and `list_import_sources`. Tool filters may narrow that set. No extension tools or writes are available.
- `Dockerfile.demo` intentionally omits `VOLUME ["/data"]` so the baked-in sample repo and SQLite databases are served on Cloud Run.
