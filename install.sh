#!/usr/bin/env bash
set -euo pipefail

if ! command -v docker >/dev/null 2>&1; then
  echo "Error: docker is required." >&2
  exit 1
fi

if [ ! -f .env ]; then
  if command -v openssl >/dev/null 2>&1; then
    JWT_SECRET=$(openssl rand -hex 32)
    ADMIN_PASS=$(openssl rand -hex 16)
  else
    JWT_SECRET=$(python3 -c 'import secrets; print(secrets.token_hex(32))')
    ADMIN_PASS=$(python3 -c 'import secrets; print(secrets.token_hex(16))')
  fi

  BASE_URL="${BASE_URL:-http://127.0.0.1:3333}"
  PORT="${PORT:-3333}"

  cat > .env <<EOF
BASE_URL=${BASE_URL}
PORT=${PORT}
AUTH_MODE=local
LOCAL_ADMIN_USERNAME=admin
LOCAL_ADMIN_PASSWORD=${ADMIN_PASS}
JWT_SECRET=${JWT_SECRET}
LLM_ASSIST_ENABLED=false
LLM_ASSIST_PROVIDER=none
EOF
  chmod 600 .env
  echo "Generated .env with random credentials:"
  echo "  Username: admin"
  echo "  Password: ${ADMIN_PASS}"
fi

docker compose up -d --build

echo "Waiting for Distral Docs healthcheck..."
PORT_VAL=$(grep -E '^PORT=' .env | cut -d= -f2 || echo 3333)
for i in $(seq 1 30); do
  if curl -sf "http://127.0.0.1:${PORT_VAL:-3333}/health" >/dev/null 2>&1; then
    echo "Distral Docs is running!"
    echo "  Web Reader: http://127.0.0.1:${PORT_VAL:-3333}/"
    echo "  MCP Endpoint: http://127.0.0.1:${PORT_VAL:-3333}/mcp"
    exit 0
  fi
  sleep 1
done

echo "Warning: healthcheck did not respond within 30s. Check 'docker compose logs'." >&2
exit 1
