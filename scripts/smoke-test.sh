#!/usr/bin/env bash
# Checks a running Distral server from the outside, the way a chatbot would
# first see it. Usage: scripts/smoke-test.sh [base-url]   (default http://127.0.0.1:3333)
set -euo pipefail

BASE="${1:-http://127.0.0.1:3333}"
BASE="${BASE%/}"
fail() { echo "FAIL: $*" >&2; exit 1; }
pass() { echo "ok   $*"; }

# 1. Health
curl -sf "$BASE/health" | grep -q '"status":"ok"' || fail "/health did not report ok"
pass "/health"

# 2. Unauthenticated MCP call is refused with a pointer to the resource metadata
headers="$(curl -s -o /dev/null -D - -X POST "$BASE/mcp" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')"
echo "$headers" | head -1 | grep -q ' 401' || fail "/mcp without a token did not return 401"
echo "$headers" | grep -i '^www-authenticate:' | grep -q 'resource_metadata=' \
  || fail "/mcp 401 has no resource_metadata in WWW-Authenticate"
pass "/mcp refuses anonymous calls with resource_metadata"

# 3. Discovery documents
prm="$(curl -sf "$BASE/.well-known/oauth-protected-resource")" || fail "protected resource metadata missing"
echo "$prm" | grep -q '"authorization_servers"' || fail "protected resource metadata has no authorization_servers"
pass "/.well-known/oauth-protected-resource"

asm="$(curl -sf "$BASE/.well-known/oauth-authorization-server")" || fail "authorization server metadata missing"
for field in authorization_endpoint token_endpoint registration_endpoint code_challenge_methods_supported; do
  echo "$asm" | grep -q "\"$field\"" || fail "authorization server metadata has no $field"
done
echo "$asm" | grep -q '"S256"' || fail "authorization server metadata does not offer PKCE S256"
pass "/.well-known/oauth-authorization-server"

# 4. Oversized bodies are refused before parsing
code="$(head -c 70000 /dev/zero | tr '\0' 'a' | curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/oauth/token" \
  -H 'content-type: application/x-www-form-urlencoded' --data-binary @-)"
[ "$code" = "413" ] || fail "oversized /oauth/token body returned $code, expected 413"
pass "oversized OAuth body refused"

# 5. Web reader
curl -sf "$BASE/" | grep -qi '<html' || fail "web reader index did not load"
pass "web reader"

echo "Smoke test passed for $BASE"
