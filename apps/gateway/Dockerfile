# The Distral front door (mcp.distral.app). Build from the repository root:
#   docker build -f apps/gateway/Dockerfile -t distral-gateway .
# Stateless: state lives in Postgres (GATEWAY_DATABASE_URL), so the image has no volume.

FROM node:26-slim AS builder

WORKDIR /app

# npm ci needs every workspace manifest named in the lockfile, but only the gateway is installed.
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY packages/core/package.json packages/core/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/server/package.json apps/server/package.json
COPY apps/gateway/package.json apps/gateway/package.json

# TypeScript is a root dev dependency, so the builder installs the root too.
RUN npm ci --workspace=@distral/gateway --include-workspace-root

COPY apps/gateway/tsconfig.json apps/gateway/tsconfig.json
COPY apps/gateway/src apps/gateway/src

RUN npm run build --workspace=@distral/gateway

FROM node:26-slim AS runtime

WORKDIR /app

# Take Debian security updates the base image doesn't have yet; the Trivy
# scan in CI fails on fixable high and critical findings.
RUN apt-get update && apt-get upgrade -y --no-install-recommends \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY packages/core/package.json packages/core/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/server/package.json apps/server/package.json
COPY apps/gateway/package.json apps/gateway/package.json

# The gateway runs with node alone. Dropping npm, npx and corepack after the
# install removes their bundled dependencies (and their CVEs) from the image.
RUN npm ci --omit=dev --workspace=@distral/gateway \
  && npm cache clean --force \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
     /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /root/.npm

COPY --from=builder /app/apps/gateway/dist apps/gateway/dist
COPY apps/gateway/assets apps/gateway/assets

# Only used when no GATEWAY_DATABASE_URL is set (local runs on SQLite).
RUN mkdir -p /app/data && chown node:node /app/data

USER node

ENV NODE_ENV=production
ENV HOST=0.0.0.0
# Cloud Run sets PORT itself; 8080 is its default.
ENV PORT=8080

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

CMD ["node", "apps/gateway/dist/index.js"]
