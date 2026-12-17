#!/usr/bin/env bash
# Smoke test for a running gateway image: health, OAuth metadata, the MCP sign-in
# challenge, and a client registration (which proves the store is writable).
# Usage: scripts/gateway-smoke-test.sh http://127.0.0.1:8080
set -euo pipefail
BASE="${1:-http://127.0.0.1:8080}"

for i in $(seq 1 30); do
  curl -sf "$BASE/health" >/dev/null && break
  [ "$i" = 30 ] && { echo "gateway did not become healthy" >&2; exit 1; }
  sleep 1
done
curl -sf "$BASE/health" | grep -q '"distral-gateway"'

curl -sf "$BASE/.well-known/oauth-authorization-server" | grep -q '"code_challenge_methods_supported":\["S256"\]'
curl -sf "$BASE/.well-known/oauth-protected-resource/mcp" | grep -q '"resource"'

status=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/mcp" -H 'content-type: application/json' -d '{}')
[ "$status" = 401 ] || { echo "/mcp without a token returned $status, expected 401" >&2; exit 1; }

curl -sf -X POST "$BASE/oauth/register" -H 'content-type: application/json' \
  -d '{"client_name":"smoke test","redirect_uris":["http://127.0.0.1:9/callback"]}' | grep -q '"client_id"'

echo "gateway smoke test passed at $BASE"
