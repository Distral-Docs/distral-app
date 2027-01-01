# Atomic Backup/Restore & Helm Deployment

## Atomic Backup & Restore CLI

Distral Docs keeps durable state in `state.db`, `auth.db`, and the canonical Git repository (`repo/`). `index.db` is strictly rebuildable from Git.

```bash
# Create an atomic archive (SQLite VACUUM INTO + git bundle + SHA-256 manifest)
npm run backup -- create --data-dir ./data --out ./backups/distral.tar.gz

# Restore to a clean directory (verifies every SHA-256 digest and rebuilds index.db)
npm run backup -- restore --in ./backups/distral.tar.gz --target ./data-restored
```

## Kubernetes Helm Chart

A single-writer Helm chart lives at `deploy/helm/distral/`:

- Uses a `StatefulSet` with **`replicas: 1`** (required by local Git + SQLite).
- Mounts a `ReadWriteOnce` PVC at `/data`.
- Supports `existingSecret` for `JWT_SECRET`, `LOCAL_ADMIN_PASSWORD`, `OIDC_CLIENT_SECRET`, and `DISTRAL_LICENSE_KEY`.
- Includes an optional `backup.enabled=true` `CronJob` running `cli-backup.js`.

```bash
helm install distral ./deploy/helm/distral \
  --set env.BASE_URL=https://docs.example.com \
  --set existingSecret=distral-secrets
```
