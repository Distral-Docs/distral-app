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

Commands below use these placeholders. Set them in your shell first.

```bash
PROJECT=distral-cloud-prod
REGION=us-central1
PROJECT_NUMBER=$(gcloud projects describe $PROJECT --format='value(projectNumber)')
```

## 1. Database (Neon)

1. Create a Neon project in the region closest to `$REGION`.
2. Copy the **pooled** connection string: its host contains `-pooler`, and it ends in `sslmode=require`. The gateway creates its `gateway_*` tables on first start.

## 2. Google Cloud project

```bash
gcloud services enable run.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com \
  iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com --project $PROJECT

# Where Cloud Run pulls the image from.
gcloud artifacts repositories create distral --repository-format=docker --location=$REGION --project $PROJECT
```

## 3. Secrets

```bash
openssl rand -base64 48 | gcloud secrets create gateway-jwt-secret --data-file=- --project $PROJECT
openssl rand -base64 32 | gcloud secrets create gateway-encryption-key --data-file=- --project $PROJECT
printf '%s' 'postgresql://...-pooler.../neondb?sslmode=require' | gcloud secrets create gateway-database-url --data-file=- --project $PROJECT
```

`gateway-encryption-key` protects every stored Distral token. Losing it ends every connection, and people have to connect again. Keep a copy somewhere offline.

## 4. Service accounts

```bash
# Runs the gateway: reads its three secrets, nothing else.
gcloud iam service-accounts create gateway-runtime --project $PROJECT
for s in gateway-jwt-secret gateway-encryption-key gateway-database-url; do
  gcloud secrets add-iam-policy-binding $s --project $PROJECT \
    --member=serviceAccount:gateway-runtime@$PROJECT.iam.gserviceaccount.com --role=roles/secretmanager.secretAccessor
done

# Deploys from GitHub Actions.
gcloud iam service-accounts create gateway-deployer --project $PROJECT
gcloud projects add-iam-policy-binding $PROJECT \
  --member=serviceAccount:gateway-deployer@$PROJECT.iam.gserviceaccount.com --role=roles/run.admin
gcloud artifacts repositories add-iam-policy-binding distral --location=$REGION --project $PROJECT \
  --member=serviceAccount:gateway-deployer@$PROJECT.iam.gserviceaccount.com --role=roles/artifactregistry.writer
gcloud iam service-accounts add-iam-policy-binding gateway-runtime@$PROJECT.iam.gserviceaccount.com --project $PROJECT \
  --member=serviceAccount:gateway-deployer@$PROJECT.iam.gserviceaccount.com --role=roles/iam.serviceAccountUser
```

## 5. Let GitHub Actions sign in (Workload Identity Federation)

Only jobs in this repository's `gateway-production` environment can act as the deployer.

```bash
gcloud iam workload-identity-pools create github --location=global --project $PROJECT
gcloud iam workload-identity-pools providers create-oidc distral-app --location=global --project $PROJECT \
  --workload-identity-pool=github \
  --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping=google.subject=assertion.sub,attribute.repository=assertion.repository \
  --attribute-condition="assertion.repository == 'Distral-Docs/distral-app'"

gcloud iam service-accounts add-iam-policy-binding gateway-deployer@$PROJECT.iam.gserviceaccount.com --project $PROJECT \
  --role=roles/iam.workloadIdentityUser \
  --member="principal://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/subject/repo:Distral-Docs/distral-app:environment:gateway-production"
```

## 6. GitHub environment

In the repository's **Settings → Environments**, create `gateway-production`. Limit it to the `main` branch and `v*` tags, and add yourself as a required reviewer if every deploy should wait for a click. Then add these environment **variables** (none of them are secret):

| Variable | Value |
| --- | --- |
| `GCP_PROJECT_ID` | `distral-cloud-prod` |
| `GCP_REGION` | `us-central1` |
| `GCP_WORKLOAD_IDENTITY_PROVIDER` | `projects/<PROJECT_NUMBER>/locations/global/workloadIdentityPools/github/providers/distral-app` |
| `GCP_DEPLOY_SERVICE_ACCOUNT` | `gateway-deployer@distral-cloud-prod.iam.gserviceaccount.com` |
| `GCP_RUNTIME_SERVICE_ACCOUNT` | `gateway-runtime@distral-cloud-prod.iam.gserviceaccount.com` |
| `GCP_ARTIFACT_REPOSITORY` | `distral` |
| `GATEWAY_BASE_URL` | `https://mcp.distral.app` |
| `CLOUD_TENANTS` | JSON map of Cloud workspaces, e.g. `{"acme":"https://acme.cloud.distral.app"}`. `{}` until the first tenant exists. |
| `GATEWAY_SERVICE` | Optional, default `mcp-frontdoor` |
| `GATEWAY_MAX_INSTANCES` | Optional, default `10` |

## 7. First deploy

Run **Actions → Deploy gateway** with tag `edge` (or a release such as `0.4.0`). The workflow copies that image's digest to Artifact Registry, deploys it with a 60-minute request timeout (so streamed MCP responses aren't cut), and checks `/health` and the OAuth issuer on the new revision.

To deploy every stable release automatically, set the repository variable `GATEWAY_AUTO_DEPLOY` to `true`. Pre-releases never deploy.

## 8. Domain and Cloudflare

1. Map the domain: `gcloud beta run domain-mappings create --service=mcp-frontdoor --domain=mcp.distral.app --region=$REGION --project $PROJECT`. Domain mappings are a preview feature and only some regions support them; `us-central1` does. Otherwise put a global external Application Load Balancer in front.
2. In Cloudflare, add the DNS record the command prints (a `CNAME` to `ghs.googlehosted.com`) as **DNS only** until Google has issued the certificate. Then switch it to **Proxied**, with SSL/TLS mode **Full (strict)**.
3. Add a WAF custom rule that skips bot fight mode, managed challenges and Cloudflare Access for `/.well-known/*`, `/oauth/*` and `/mcp`. AI clients can't solve challenges.
4. Add a rate-limiting rule for `POST /oauth/register`, for example 30 requests per IP per hour. The gateway's own limit counts per instance, so the edge rule is the real one.

Check it end to end: `curl https://mcp.distral.app/.well-known/oauth-authorization-server` should show `"issuer":"https://mcp.distral.app"`.
