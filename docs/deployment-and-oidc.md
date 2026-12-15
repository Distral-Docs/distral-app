# Self-Hosted Deployment, OIDC, Backups & Upgrades

Distral Docs packages the HTTP MCP server, OAuth 2.1 Authorization Server, Git+Markdown canonical store, SQLite derived search index, and Modern Swiss Wiki Web/PWA reader into a single container.

---

## 1. Single-Command Docker Compose Quickstart

```bash
cp .env.example .env
# Or run the automated bootstrapper which generates random secrets:
./install.sh
```

Persistent state is stored inside the `distral_data` Docker volume mounted at `/data`:
- `/data/repo`: Canonical Git repository (`_schema/`, `wiki/`, optional `raw/`)
- `/data/index.db`: Rebuildable SQLite FTS5 search index, audit log, and review proposals
- `/data/auth.db`: OAuth 2.1 clients, refresh tokens, and hashed Personal Access Tokens (`dst_pat_...`)
- `/data/.jwt-secret` and `/data/.local-admin-password`: Auto-generated secrets if not provided via env

---

## 2. Upstream OIDC Bridge (Authentik, ZITADEL, Google)

To delegate user login to an upstream OIDC Identity Provider instead of local credentials:

1. Create a Confidential (or PKCE Public) OIDC application in your IdP with callback URL:
   ```text
   https://docs.example.com/oauth/callback
   ```
2. Set the following in `.env`:
   ```env
   BASE_URL=https://docs.example.com
   AUTH_MODE=oidc
   OIDC_ISSUER_URL=https://auth.example.com/application/o/distral/
   OIDC_CLIENT_ID=<your-client-id>
   OIDC_CLIENT_SECRET=<your-client-secret>
   OIDC_SCOPES=openid profile email
   ```
3. Restart with `docker compose up -d`.

### Cloudflare Tunnel / Access Bypass Rules

If exposing Distral Docs behind Cloudflare Access, bypass browser interstitials on:
- `/.well-known/*`
- `/oauth/*`
- `/mcp`

OAuth 2.1 + PKCE (`S256`) and audience-bound JWT / scoped PAT verification run directly in Distral Docs.

---

## 3. Optional Server-Side LLM Assistance (Off by Default)

Normal reads and writes do **not** call any server-side LLM. If you explicitly want optional server-side reconciliation or reviewable Mermaid diagram suggestions:

```env
LLM_ASSIST_ENABLED=true
LLM_ASSIST_PROVIDER=ollama   # none | ollama | openai_compatible | anthropic | gemini
LLM_ASSIST_MODEL=ling-3.0-tiny:int4
LLM_ASSIST_BASE_URL=http://host.docker.internal:11434
LLM_ASSIST_MAX_INPUT_CHARS=24000
```

Assisted outputs are returned only as `pending_review` proposals or conflict suggestions—never silently committed to Git.

---

## 4. Backups & Restores

Because `/data/index.db` is rebuildable from `/data/repo`, backing up `/data/repo` (plus `/data/auth.db` if preserving issued PATs/DCR clients) preserves the complete knowledge base:

```bash
docker run --rm \
  -v distral-docs_distral_data:/data:ro \
  -v "$(pwd)":/backup \
  alpine tar czf /backup/distral-backup-$(date +%Y%m%d).tgz -C /data repo auth.db
```

To restore:

```bash
docker compose down
docker run --rm \
  -v distral-docs_distral_data:/data \
  -v "$(pwd)":/backup \
  alpine sh -c "tar xzf /backup/distral-backup-YYYYMMDD.tgz -C /data"
docker compose up -d
```

If `/data/index.db` is deleted or missing on startup, Distral Docs automatically rebuilds it from `/data/repo`.

---

## 5. Upgrades

```bash
git pull
docker compose up -d --build
```

For optional Forgejo/GitHub two-way Git sync, see [git-remote-sync.md](git-remote-sync.md).
