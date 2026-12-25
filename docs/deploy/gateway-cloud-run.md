# Deploying the gateway (mcp.distral.app) on Cloud Run

The gateway is the front door that lets Claude, ChatGPT and other clients connect to any Distral workspace at one URL, `https://mcp.distral.app/mcp`. This guide sets up its hosting once. After that, a release deploys it automatically, or you run **Actions → Deploy gateway** by hand.

What runs where:

| Piece | Where |
| --- | --- |
| Image | `ghcr.io/distral-docs/distral-gateway`, built by CI on every commit to `main` (`:edge`, `:sha-<commit>`) and promoted and signed on release (`:X.Y.Z`, `:latest`) |
| Runtime | Cloud Run service `mcp-frontdoor`, copied from GHCR to Artifact Registry by digest at deploy time |
| Database | Neon Postgres, pooled connection string |
| Secrets | GCP Secret Manager |
| Sign-in from GitHub | Workload Identity Federation (no service account keys) |
| Edge | Cloudflare, proxied, SSL Full (strict) |

The deployment workflow sets `min-instances=0` for the gateway. This is independent of [Managed Cloud workspace provisioning and sleep](../deployment-and-oidc.md#managed-cloud): workspace containers run on a shared VM. Dedicated/Warm keeps one workspace container running, not a gateway instance. A first call can still encounter gateway or database startup latency.

Commands below use these shell variables. Set them first, using your own project ID.

> **zsh users (the macOS default):** the commands below have no `#` comment lines, so they paste cleanly. If you add your own comments, run `setopt interactivecomments` first, or zsh treats `#` lines as commands.

```bash
PROJECT=distral-cloud
REGION=us-central1
PROJECT_NUMBER=$(gcloud projects describe $PROJECT --format='value(projectNumber)')
```

## 1. Database (Neon)

1. Sign in at [console.neon.tech](https://console.neon.tech) (GitHub or Google sign-in works).
2. Click **New project** and fill in:
   - **Project name:** `distral-gateway`
   - **Postgres version:** the default (latest)
   - **Region:** the one closest to Cloud Run's `us-central1` (Iowa). If Neon offers a Google Cloud `us-central1` region, pick it. Otherwise pick **AWS US East 2 (Ohio)**.
   - **Database name:** `gateway` (or keep the default `neondb`)
3. Click **Create project**. Neon opens a **Connect** dialog. If you closed it, click **Connect** on the project dashboard.
4. In that dialog, turn **Connection pooling** on. The host in the string changes to one with `-pooler` in it.
5. Copy the connection string. It looks like `postgresql://neondb_owner:<password>@ep-xxxx-pooler.us-east-2.aws.neon.tech/gateway?sslmode=require`. Keep it for step 3. Don't paste it anywhere public: it holds the password.

The gateway creates its `gateway_*` tables itself on first start, so there's nothing else to run.

Prefer the terminal? With the [Neon CLI](https://neon.com/docs/reference/neon-cli): `npx neonctl auth`, then `npx neonctl projects create --name distral-gateway`, then `npx neonctl connection-string --pooled`.

## 2. Google Cloud project

```bash
gcloud services enable run.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com \
  iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com --project $PROJECT
gcloud artifacts repositories create distral --repository-format=docker --location=$REGION --project $PROJECT
```

The `distral` repository is where Cloud Run pulls the image from.

## 3. Secrets

```bash
openssl rand -base64 48 | gcloud secrets create gateway-jwt-secret --data-file=- --project $PROJECT
openssl rand -base64 32 | gcloud secrets create gateway-encryption-key --data-file=- --project $PROJECT
printf '%s' 'PASTE-THE-NEON-POOLED-CONNECTION-STRING-HERE' | gcloud secrets create gateway-database-url --data-file=- --project $PROJECT
```

`gateway-encryption-key` protects every stored Distral token. Losing it ends every connection, and people have to connect again. Keep a copy somewhere offline.

If you created `gateway-database-url` before you had the Neon string, add the real one as a new version: `printf '%s' '<string>' | gcloud secrets versions add gateway-database-url --data-file=- --project $PROJECT`.

## 4. Service accounts

`gateway-runtime` runs the gateway and can only read its three secrets. `gateway-deployer` is what GitHub Actions uses to deploy.

```bash
gcloud iam service-accounts create gateway-runtime --project $PROJECT
gcloud iam service-accounts create gateway-deployer --project $PROJECT
sleep 60
```

New service accounts take up to a minute to show up everywhere. If a binding below fails with "does not exist", wait a little and run it again.

```bash
for s in gateway-jwt-secret gateway-encryption-key gateway-database-url; do
  gcloud secrets add-iam-policy-binding $s --project $PROJECT \
    --member=serviceAccount:gateway-runtime@$PROJECT.iam.gserviceaccount.com --role=roles/secretmanager.secretAccessor
done
gcloud projects add-iam-policy-binding $PROJECT \
  --member=serviceAccount:gateway-deployer@$PROJECT.iam.gserviceaccount.com --role=roles/run.admin
gcloud artifacts repositories add-iam-policy-binding distral --location=$REGION --project $PROJECT \
  --member=serviceAccount:gateway-deployer@$PROJECT.iam.gserviceaccount.com --role=roles/artifactregistry.writer
gcloud iam service-accounts add-iam-policy-binding gateway-runtime@$PROJECT.iam.gserviceaccount.com --project $PROJECT \
  --member=serviceAccount:gateway-deployer@$PROJECT.iam.gserviceaccount.com --role=roles/iam.serviceAccountUser
```

## 5. Let GitHub Actions sign in (Workload Identity Federation)

Only jobs in this repository's `gateway-production` environment can act as the deployer. The binding matches the token's `environment` claim rather than its whole subject (`sub`), because the subject's format can differ between organizations and setups, and a binding on the wrong subject fails with `Permission 'iam.serviceAccounts.getAccessToken' denied`.

```bash
gcloud iam workload-identity-pools create github --location=global --project $PROJECT
gcloud iam workload-identity-pools providers create-oidc distral-app --location=global --project $PROJECT \
  --workload-identity-pool=github \
  --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.environment=has(assertion.environment) ? assertion.environment : ''" \
  --attribute-condition="assertion.repository == 'Distral-Docs/distral-app'"
gcloud iam service-accounts add-iam-policy-binding gateway-deployer@$PROJECT.iam.gserviceaccount.com --project $PROJECT \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/attribute.environment/gateway-production"
```

If you created the provider before this mapping was added, update it with `gcloud iam workload-identity-pools providers update-oidc distral-app` and the same `--location`, `--workload-identity-pool`, `--project` and `--attribute-mapping`, then add the binding above.

Check that the binding is there. The output must list `roles/iam.workloadIdentityUser` with the `principalSet://.../attribute.environment/gateway-production` member:

```bash
gcloud iam service-accounts get-iam-policy gateway-deployer@$PROJECT.iam.gserviceaccount.com --project $PROJECT
```

If it's missing, run the `add-iam-policy-binding` command again; it often fails right after the service account is created. New bindings can take a few minutes to apply. Until then, the deploy fails at "Sign in to Google Cloud" with `Permission 'iam.serviceAccounts.getAccessToken' denied`, and the log prints the subject GitHub presented.

This binding only lets jobs in the `gateway-production` environment act as the deployer. A wider binding to `principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/attribute.repository/Distral-Docs/distral-app` also works, but then any workflow in the repository can deploy, including one on an unreviewed branch. Prefer the environment binding, and remove the wider one once deploys work.

Print the provider name for step 6: `echo projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/providers/distral-app`.

## 6. GitHub environment

In the repository's **Settings → Environments**, create `gateway-production`. Limit it to the `main` branch and `v*` tags, and add yourself as a required reviewer if every deploy should wait for a click. Then add these environment **variables** (none of them are secret):

| Variable | Value |
| --- | --- |
| `GCP_PROJECT_ID` | your project ID, e.g. `distral-cloud` |
| `GCP_REGION` | `us-central1` |
| `GCP_WORKLOAD_IDENTITY_PROVIDER` | the line printed at the end of step 5 |
| `GCP_DEPLOY_SERVICE_ACCOUNT` | `gateway-deployer@<project-id>.iam.gserviceaccount.com` |
| `GCP_RUNTIME_SERVICE_ACCOUNT` | `gateway-runtime@<project-id>.iam.gserviceaccount.com` |
| `GCP_ARTIFACT_REPOSITORY` | `distral` |
| `GATEWAY_BASE_URL` | `https://mcp.distral.app` |
| `CLOUD_URL` | Set to `https://cloud.distral.app` to show **Continue with Distral Cloud**. Leave unset for self-hosted connections only. |
| `GATEWAY_SERVICE` | Optional, default `mcp-frontdoor` |
| `GATEWAY_MAX_INSTANCES` | Optional, default `10` |
| `OPENAI_APPS_CHALLENGE` | Optional. The ChatGPT app submission's domain-verification token |
| `GATEWAY_ICON_URL` | Optional. A public `https://storage.googleapis.com/...png` copy of `icon-512.png`. Gemini only shows custom-connector icons from Google-hosted addresses; see below. |

### Connector icon for Gemini (optional)

Gemini's web app only loads images from Google hosts, so it can't show `https://mcp.distral.app/icon-512.png` and falls back to a puzzle piece. Put a copy in a public Cloud Storage bucket and point `GATEWAY_ICON_URL` at it:

```bash
gcloud storage buckets create gs://distral-public-assets --project=distral-cloud --location=us-central1 --uniform-bucket-level-access
gcloud storage buckets add-iam-policy-binding gs://distral-public-assets --member=allUsers --role=roles/storage.objectViewer
gcloud storage cp apps/web/public/icon-512.png gs://distral-public-assets/icon-512.png --cache-control="public, max-age=86400"
```

Then set the variable to `https://storage.googleapis.com/distral-public-assets/icon-512.png` and redeploy. The gateway lists it first in `serverInfo.icons` and as `logo_uri` in its OAuth metadata. Remove and re-add the connector in Gemini to see it; Gemini doesn't refresh icons for existing connectors.

## 7. First deploy

Run **Actions → Deploy gateway** with tag `edge` (or a release such as `0.4.0`). The workflow copies that image's digest to Artifact Registry, deploys it with a 60-minute request timeout (so streamed MCP responses aren't cut), and checks `/health` and the OAuth issuer on the new revision.

After that, deploys are automatic: every push to `main` that changes the gateway (`apps/gateway/`, the root `package.json`, `package-lock.json`, `tsconfig.base.json` or this workflow) deploys the image CI just built and tested, once all CI jobs pass. Merging a pull request is enough. To pause it, set the repository variable `GATEWAY_DEPLOY_ON_MAIN` to `false` and deploy by hand from **Actions → Deploy gateway**.

Releases can also deploy, if you set the repository variable `GATEWAY_AUTO_DEPLOY` to `true`, but with deploys from `main` on, leave it off: a release is cut from an earlier `main` commit and could roll the gateway back. Pre-releases never deploy.

## 8. Domain and Cloudflare

1. Map the domain: `gcloud beta run domain-mappings create --service=mcp-frontdoor --domain=mcp.distral.app --region=$REGION --project $PROJECT`. Domain mappings are a preview feature and only some regions support them; `us-central1` does. Otherwise put a global external Application Load Balancer in front.
2. In Cloudflare, add the DNS record the command prints (a `CNAME` to `ghs.googlehosted.com`) as **DNS only** until Google has issued the certificate. Then switch it to **Proxied**, with SSL/TLS mode **Full (strict)**.
3. Add a WAF custom rule that skips bot fight mode, managed challenges and Cloudflare Access for `/.well-known/*`, `/oauth/*` and `/mcp`. AI clients can't solve challenges.
4. Add a rate-limiting rule for `POST /oauth/register`, for example 30 requests per IP per hour. The gateway's own limit counts per instance, so the edge rule is the real one.

Check it end to end: `curl https://mcp.distral.app/.well-known/oauth-authorization-server` should show `"issuer":"https://mcp.distral.app"`.

For Cloud connections, verify that the Cloud control plane accepts the gateway callback at `https://mcp.distral.app/oauth/cloud/callback`. Connect an invited account and make a read-only MCP call after its Standard workspace has gone idle. The router can take up to five seconds to forward the request. If it returns a [workspace `503`](../../apps/gateway/README.md#waking-a-workspace), the edge must preserve the JSON and `Retry-After` header. Don't configure automatic POST retries or substitute an HTML error page. No additional wake credentials are needed.
