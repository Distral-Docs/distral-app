#!/usr/bin/env bash
# Installs (or upgrades) a self-hosted Distral Docs server with Docker.
#
# Without a checkout:
#   curl -fsSL https://distral.app/install | bash
# (distral.app/install serves this file from main; the raw GitHub URL works too)
# From a checkout of this repository:
#   ./install.sh            pull the published image (about a minute)
#   ./install.sh --build    build the image from this checkout instead (several minutes)
#
# Run it again at any time to upgrade to the newest release. Settings and
# credentials live in .env next to docker-compose.yml and are never overwritten.
#
# Environment:
#   DISTRAL_DIR     where to install without a checkout (default: ~/distral-docs)
#   DISTRAL_IMAGE   image to run (default: ghcr.io/distral-docs/distral-app:latest)
#   DISTRAL_PULL=0  don't pull; use DISTRAL_IMAGE as it is on this machine
#   BASE_URL, PORT  public URL and host port for a new install
set -euo pipefail

main() {
  local repo_raw="https://raw.githubusercontent.com/Distral-Docs/distral-app/main"
  local default_image="ghcr.io/distral-docs/distral-app:latest"
  local build=0

  for arg in "$@"; do
    case "$arg" in
      --build) build=1 ;;
      -h|--help) sed -n '2,18p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//'; exit 0 ;;
      *) echo "Unknown option: $arg (try --help)" >&2; exit 2 ;;
    esac
  done

  # 1. Docker must be installed, running and new enough for `docker compose`.
  if ! command -v docker >/dev/null 2>&1; then
    echo "Error: Docker is required. Install Docker Desktop (Mac, Windows) or Docker Engine (Linux): https://docs.docker.com/get-docker/" >&2
    exit 1
  fi
  if ! docker info >/dev/null 2>&1; then
    echo "Error: Docker is installed but not reachable. Start Docker Desktop, or on Linux check that your user may run docker (or use sudo)." >&2
    exit 1
  fi
  if ! docker compose version >/dev/null 2>&1; then
    echo "Error: the Docker Compose plugin (docker compose) is required: https://docs.docker.com/compose/install/" >&2
    exit 1
  fi
  if ! command -v curl >/dev/null 2>&1; then
    echo "Error: curl is required." >&2
    exit 1
  fi

  # 2. Work here if this is a checkout or an earlier install, otherwise in DISTRAL_DIR.
  if ! { [ -f docker-compose.yml ] && grep -q 'distral' docker-compose.yml; }; then
    if [ "$build" = 1 ]; then
      echo "Error: --build needs a checkout: git clone https://github.com/Distral-Docs/distral-app && cd distral-app && ./install.sh --build" >&2
      exit 1
    fi
    local dir="${DISTRAL_DIR:-$HOME/distral-docs}"
    mkdir -p "$dir"
    cd "$dir"
  fi
  if [ ! -f docker-compose.yml ]; then
    echo "Downloading docker-compose.yml into $(pwd)"
    curl -fsSL "$repo_raw/docker-compose.yml" -o docker-compose.yml
  fi
  if [ "$build" = 1 ] && [ ! -f Dockerfile ]; then
    echo "Error: --build needs a checkout of the repository (no Dockerfile in $(pwd))." >&2
    exit 1
  fi

  # 3. First run: write .env with random secrets.
  local new_password=""
  if [ ! -f .env ]; then
    local jwt_secret
    jwt_secret="$(random_hex 32)"
    new_password="$(random_hex 16)"
    cat > .env <<EOF
BASE_URL=${BASE_URL:-http://127.0.0.1:3333}
PORT=${PORT:-3333}
AUTH_MODE=local
LOCAL_ADMIN_USERNAME=admin
LOCAL_ADMIN_PASSWORD=${new_password}
JWT_SECRET=${jwt_secret}
LLM_ASSIST_ENABLED=false
LLM_ASSIST_PROVIDER=none
# Image to run. Pin a release (for example :0.4) to take patches only.
DISTRAL_IMAGE=${DISTRAL_IMAGE:-$default_image}
EOF
    chmod 600 .env
  fi

  # 4. --build makes every later `docker compose` command here use the local build.
  if [ "$build" = 1 ] && ! grep -q '^COMPOSE_FILE=' .env; then
    echo "COMPOSE_FILE=docker-compose.yml:docker-compose.build.yml" >> .env
  fi

  # 5. Start it.
  if [ "$build" = 1 ] || grep -q '^COMPOSE_FILE=.*docker-compose.build.yml' .env; then
    echo "Building Distral Docs from source. This takes several minutes the first time."
    docker compose up -d --build
  elif [ "${DISTRAL_PULL:-1}" = 0 ]; then
    docker compose up -d --pull never
  else
    echo "Pulling the Distral Docs image…"
    if ! docker compose pull; then
      echo "Error: could not pull the image. Check your network, or build from a checkout with ./install.sh --build" >&2
      exit 1
    fi
    docker compose up -d
  fi

  # 6. Wait for it to answer.
  local port
  port="$(grep -E '^PORT=' .env | cut -d= -f2 || true)"
  port="${port:-3333}"
  echo "Waiting for Distral Docs to start…"
  for _ in $(seq 1 60); do
    if curl -sf "http://127.0.0.1:${port}/health" >/dev/null 2>&1; then
      echo ""
      echo "Distral Docs is running."
      echo "  Web reader:   http://127.0.0.1:${port}/"
      echo "  MCP endpoint: http://127.0.0.1:${port}/mcp"
      if [ -n "$new_password" ]; then
        echo "  Username:     admin"
        echo "  Password:     ${new_password}"
        echo "  (saved in $(pwd)/.env)"
      else
        echo "  Sign in with the admin password in $(pwd)/.env"
      fi
      echo ""
      echo "Run this installer again at any time to upgrade."
      exit 0
    fi
    sleep 1
  done

  echo "Warning: Distral Docs did not answer within 60s. Check: cd $(pwd) && docker compose logs" >&2
  exit 1
}

random_hex() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$1"
  else
    head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'
  fi
}

# Everything runs from main, so a download cut short never runs half a script.
main "$@"
