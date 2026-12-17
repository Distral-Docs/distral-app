# Reviewer workspace (`review.distral.app`)

A small Distral server for the people who review Distral's listings in the Claude and ChatGPT directories. Reviewers add `https://mcp.distral.app/mcp`, enter the workspace name **review**, and sign in with a plain username and password (no MFA, as both directories require). The workspace is seeded with sample pages and one open proposal, so every test case in [docs/connectors/README.md](../../docs/connectors/README.md#listing-copy) has data.

It runs on one `e2-small` VM in the `distral-cloud` project with Docker Compose: Distral, plus a Cloudflare Tunnel so the VM needs no open ports. It's also a first, hand-built version of the Cloud tenant layout (one container and one disk per tenant, behind the tunnel).

> Use `review.distral.app`, not `review.cloud.distral.app`. Cloudflare's free certificate covers one level of subdomain (`*.distral.app`). Two levels need Advanced Certificate Manager, which Cloud tenants will need later anyway.

## 1. Cloudflare Tunnel

1. Cloudflare dashboard → **Zero Trust → Networks → Tunnels → Create a tunnel** → **Cloudflared** → name it `distral-review`.
2. Copy the token from the install command (the long string after `--token`). It goes into `.env` as `CLOUDFLARE_TUNNEL_TOKEN`.
3. **Public hostname:** subdomain `review`, domain `distral.app`, service type `HTTP`, URL `distral:3333`.
4. **Security → WAF → Custom rules:** make sure bot fight mode, managed challenges and Access don't apply to `review.distral.app` paths `/.well-known/*`, `/oauth/*`, `/mcp` and `/health`. The gateway calls these from Google Cloud and can't solve challenges.

## 2. The VM

```bash
gcloud compute instances create distral-review --project distral-cloud --zone us-central1-a --machine-type e2-small --image-family debian-12 --image-project debian-cloud --boot-disk-size 20GB --boot-disk-type pd-balanced
gcloud compute ssh distral-review --project distral-cloud --zone us-central1-a
```

On the VM:

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo mkdir -p /opt/distral-review/seed && cd /opt/distral-review
sudo curl -fsSLo compose.yml https://raw.githubusercontent.com/Distral-Docs/distral-app/main/deploy/review-workspace/compose.yml
sudo curl -fsSLo .env https://raw.githubusercontent.com/Distral-Docs/distral-app/main/deploy/review-workspace/.env.example
sudo curl -fsSLo seed/seed.mjs https://raw.githubusercontent.com/Distral-Docs/distral-app/main/deploy/review-workspace/seed/seed.mjs
sudo nano .env
```

Fill in `.env` (the comments say how to generate each value). Keep `REVIEWER_PASSWORD` somewhere safe: it goes into both submission forms. Then:

```bash
sudo docker compose up -d
sleep 10 && curl -s http://127.0.0.1:3333/health
sudo docker compose exec distral node /seed/seed.mjs
```

`/health` should show `"connect_relay":"allow"`. The seed script prints one `added` line per page and one for the proposal; running it again skips what's there.

## 3. Add it to the gateway

In GitHub → **Settings → Environments → gateway-production → Variables**, set `CLOUD_TENANTS` to:

```json
{"review":"https://review.distral.app"}
```

Then run **Actions → Deploy gateway** with tag `edge` (or merge any gateway change). Check it from your own ChatGPT or Claude: add `https://mcp.distral.app/mcp`, type `review`, sign in as the reviewer, and ask "Search Distral for pages about onboarding."

## Upkeep

- **Updates:** `sudo docker compose pull && sudo docker compose up -d` on the VM.
- **Reset after a review:** `sudo docker compose down -v && sudo docker compose up -d`, then run the seed again. This deletes everything reviewers wrote.
- **Cost:** about US$15 a month for the VM and disk.
- **Backups:** not needed; the seed script rebuilds it.
