# Reviewer workspace (`review` on Distral Cloud)

A Distral Cloud workspace for the people who review Distral's listings in the Claude and ChatGPT directories. Reviewers add `https://mcp.distral.app/mcp`, pick **Continue with Distral Cloud**, and sign in at `cloud.distral.app` with an email and password (no MFA, as both directories require). The workspace is seeded with sample pages and one open proposal, so every test case in [docs/connectors/README.md](../../docs/connectors/README.md#listing-copy) has data.

Ordinary [Managed Cloud](../../docs/deployment-and-oidc.md#managed-cloud) workspaces are provisioned automatically from an invited account. The manual operator workflow below is for a seeded reviewer workspace with a bootstrap token. Don't also create `review` through the account page. **Continue with Distral Cloud** only shows on the `mcp.distral.app` sign-in page when the gateway's `CLOUD_URL` is set ([gateway README](../../apps/gateway/README.md#distral-cloud)).

## 1. Account and workspace

With the control plane's database URL set, in a distral-cloud checkout:

```bash
export CLOUD_DATABASE_URL='<Neon pooled connection string>'
npm run build --workspace=@distral-cloud/control-plane
npm run --silent admin --workspace=@distral-cloud/control-plane -- create-user --email reviewer@distral.app --name "Directory reviewer"
npm run --silent admin --workspace=@distral-cloud/control-plane -- create-workspace --manual --name review --owner reviewer@distral.app | tail -n +2 > review.env
```

`create-user` prints the reviewer's password once. Keep it somewhere safe: it goes into both submission forms. The reviewer owns this workspace and no other, so the test cases that write and resolve proposals work.

Add a seed token to the workspace's settings before starting it (32 random characters or more):

```bash
echo "DISTRAL_BOOTSTRAP_PAT=$(openssl rand -hex 32)" >> review.env
grep DISTRAL_BOOTSTRAP_PAT review.env   # copy the value for step 3
```

## 2. Start it on the tenant host

Follow steps 2 and 3 of [Add a workspace](https://github.com/Distral-Docs/distral-cloud/blob/main/docs/tenant-host.md#5-add-a-workspace) with the name `review`: copy `review.env` to the host, `sudo tenantctl create review <port> /tmp/review.env`, then `set-upstream --name review`. Delete `review.env` afterwards.

## 3. Seed it

From your machine, in this repository:

```bash
SEED_BASE_URL=https://cloud.distral.app/w/review SEED_PAT='<the DISTRAL_BOOTSTRAP_PAT value>' node deploy/review-workspace/seed/seed.mjs
```

It prints one `added` line per page and one for the proposal; running it again skips what's there.

## 4. Check direct and gateway sign-in

First check the workspace directly: in Claude, add `https://cloud.distral.app/w/review/mcp` as a custom connector, sign in as `reviewer@distral.app`, and ask "Search Distral for pages about onboarding."

Check that `CLOUD_URL` is `https://cloud.distral.app` in the distral-app `gateway-production` environment. If you change it, [redeploy the gateway](../../docs/deploy/gateway-cloud-run.md) for the change to take effect.

From your own ChatGPT or Claude: add `https://mcp.distral.app/mcp`, pick **Continue with Distral Cloud**, sign in as `reviewer@distral.app`, and ask "Search Distral for pages about onboarding."

## Upkeep

- **Updates:** `sudo tenantctl upgrade review` on the tenant host.
- **Reset after a review:** remove the pages reviewers wrote, or `tenantctl remove review`, delete its data directory and repeat steps 2 and 3.
