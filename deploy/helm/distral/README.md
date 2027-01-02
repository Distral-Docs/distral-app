# Distral Docs Helm chart

Runs Distral Docs as one pod with one volume. It keeps its pages in a local Git repository and the
rest in SQLite, so it can't run as more than one replica.

```bash
helm install distral ./deploy/helm/distral \
  --set env.BASE_URL=https://docs.example.com \
  --set existingSecret=distral-secrets
```

`values.yaml` lists every setting. Put anything from `.env.example` under `env`, and secrets in a
Secret of your own (`existingSecret`) or under `secrets`.

## Backups

`--set backup.enabled=true` makes an archive every night on a volume of its own and keeps the last
14. That volume stays when you uninstall the chart. Copy the archives out of the cluster as well.

To restore, scale the server down and run the restore in a pod that mounts both volumes:

```bash
kubectl scale statefulset/distral-distral --replicas=0
# in a pod with the Distral image, the data volume on /data and the backups on /backups:
node apps/server/dist/cli-backup.js restore --in /backups/distral-<time>.tar.gz --target /data --force
kubectl scale statefulset/distral-distral --replicas=1
```

`--force` moves the data that was there into `/data/replaced-<time>/`; delete it once all is well.
