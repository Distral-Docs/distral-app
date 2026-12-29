FROM node:26-slim AS builder

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY packages/core/package.json packages/core/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/server/package.json apps/server/package.json
COPY apps/gateway/package.json apps/gateway/package.json

RUN npm ci

COPY packages/ packages/
COPY apps/ apps/

RUN npm run build

FROM node:26-slim AS runtime

WORKDIR /app

# Take Debian security updates the base image doesn't have yet; the Trivy
# scan in CI fails on fixable high and critical findings.
RUN apt-get update && apt-get upgrade -y --no-install-recommends \
  && apt-get install -y --no-install-recommends git ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY packages/core/package.json packages/core/package.json
COPY apps/server/package.json apps/server/package.json

# The server runs with node alone. Dropping npm, npx and corepack after the
# install removes their bundled dependencies (and their CVEs) from the image.
RUN npm ci --omit=dev --workspace=@distral/shared --workspace=@distral/core --workspace=@distral/server --include-workspace-root \
  && npm cache clean --force \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
     /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /root/.npm

COPY --from=builder /app/packages/shared/dist packages/shared/dist
COPY --from=builder /app/packages/core/dist packages/core/dist
COPY --from=builder /app/apps/server/dist apps/server/dist
COPY --from=builder /app/apps/web/dist apps/web/dist

RUN mkdir -p /data && chown -R node:node /data /app

USER node

# The commit this image was built from, shown on /health. CI passes it in.
ARG DISTRAL_COMMIT=""
ENV DISTRAL_COMMIT=${DISTRAL_COMMIT}
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3333
ENV DATA_DIR=/data
ENV WEB_DIST_DIR=/app/apps/web/dist

EXPOSE 3333

VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -sf http://127.0.0.1:3333/health || exit 1

CMD ["node", "apps/server/dist/index.js"]
