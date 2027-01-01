# Distral Docs Helm Chart

Deploys Distral Docs on Kubernetes as a **single-writer `StatefulSet` (`replicas: 1`)** backed by a `ReadWriteOnce` persistent volume storing the canonical Git repository (`repo/`) and SQLite databases (`state.db`, `auth.db`, rebuildable `index.db`).

## Install

```bash
helm install distral ./deploy/helm/distral \
  --set env.BASE_URL=https://docs.example.com \
  --set existingSecret=distral-secrets
```

## Backups

Enable `backup.enabled=true` to run an atomic `VACUUM INTO` + `git bundle` backup archive CronJob (`backup-manifest.json` with SHA-256 digests). Restore offline with:

```bash
npm run backup -- restore --in distral-YYYYMMDDTHHMMSSZ.tar.gz --target /data
```
