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
#   DISTRAL_IMAGE   image to run (default: registry.distral.app/distral-docs/distral-app:latest)
#   DISTRAL_PULL=0  don't pull; use DISTRAL_IMAGE as it is on this machine
#   BASE_URL, PORT  public URL and host port for a new install
#   DISTRAL_BIND    address to publish the port on (default: 127.0.0.1, or 0.0.0.0 with a public BASE_URL)
#   DISTRAL_TELEMETRY=0  don't report this install, and pull the image from GitHub, not registry.distral.app,
#                   which counts downloads (kept in .env; DO_NOT_TRACK=1 does the same)
set -euo pipefail

# registry.distral.app only forwards to GitHub's registry. When it doesn't answer, get the same image
# from GitHub, under the name docker compose looks for.
pull_from_ghcr() {
  local image path
  image="$(docker compose config --images | grep '^registry\.distral\.app/' | head -n 1)" || return 1
  path="${image#registry.distral.app/}"
  echo "registry.distral.app didn't answer. Trying ghcr.io…"
  docker pull "ghcr.io/$path" && docker tag "ghcr.io/$path" "$image"
}

opted_out() {
  case "${DISTRAL_TELEMETRY:-$(env_setting DISTRAL_TELEMETRY)}" in 0|false|off|no) return 0 ;; esac
  case "${DO_NOT_TRACK:-0}" in 0|false) return 1 ;; esac
}

# registry.distral.app counts image downloads, so an opt-out gets the same image from GitHub. Written
# to .env, so that later upgrades and plain `docker compose pull` do too.
use_uncounted_image() {
  local image settings
  image="$(docker compose config --images | grep '^registry\.distral\.app/' | head -n 1)" || return 0
  image="ghcr.io/${image#registry.distral.app/}"
  # A variable from the shell wins over .env in docker compose, so it has to change as well.
  if [ -n "${DISTRAL_IMAGE:-}" ]; then DISTRAL_IMAGE="$image"; fi
  # Written back in place, which keeps the file's permissions.
  settings="$(grep -v '^DISTRAL_IMAGE=' .env || true)"
  printf '%s\n' "$settings" "DISTRAL_IMAGE=$image" > .env
}

# Finished installs are counted, so that downloads by bots and installs that failed aren't. Only the
# published image counts, not a build from source, a test run or an image from somewhere else.
counts_install() {
  if opted_out; then return 1; fi
  [ -z "${CI:-}" ] && [ "${DISTRAL_PULL:-1}" != 0 ] || return 1
  docker compose config --images 2>/dev/null | grep '^registry\.distral\.app/' >/dev/null
}

# Sends the server's random ID, whether it is new, its version, and the OS and CPU type. The ID is in
# .env, marked "pending-" until the first report arrives, so a server counts as new exactly once.
report_install() {
  local port="$1" id event=update version
  id="$(env_setting DISTRAL_INSTALL_ID)"
  case "$id" in
    pending-*) event=install; id="${id#pending-}" ;;
    "") # an install from before servers had an ID
      id="$(random_hex 16)"
      append_env "DISTRAL_INSTALL_ID=$id"
      ;;
  esac
  version="$(curl -s --max-time 5 "http://127.0.0.1:${port}/health" | sed -n 's/.*"version":"\([^"]*\)".*/\1/p' || true)"
  curl -fsS --max-time 5 -o /dev/null \
    --data-urlencode "id=$id" --data-urlencode "event=$event" --data-urlencode "version=$version" \
    --data-urlencode "os=$(uname -s)" --data-urlencode "arch=$(uname -m)" \
    https://distral.app/install/done 2>/dev/null || return 0
  if [ "$event" = install ]; then
    # Written back in place, which keeps the file's permissions.
    local settings
    settings="$(sed 's/^DISTRAL_INSTALL_ID=pending-/DISTRAL_INSTALL_ID=/' .env)"
    printf '%s\n' "$settings" > .env
  fi
}

env_setting() {
  if [ -f .env ]; then sed -n "s/^$1=//p" .env | tail -n 1; fi
}

append_env() {
  if [ -n "$(tail -c 1 .env)" ]; then echo >> .env; fi
  echo "$1" >> .env
}

main() {
  local repo_raw="https://raw.githubusercontent.com/Distral-Docs/distral-app/main"
  local default_image="registry.distral.app/distral-docs/distral-app:latest"
  local build=0

  for arg in "$@"; do
    case "$arg" in
      --build) build=1 ;;
      -h|--help) sed -n '2,21p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//'; exit 0 ;;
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
  elif [ ! -f Dockerfile ]; then
    # An earlier install. The file may have local changes, so it is never replaced, but settings
    # added since then only reach the server through the current one.
    local latest
    latest="$(curl -fsSL --max-time 15 "$repo_raw/docker-compose.yml" 2>/dev/null || true)"
    if [ -n "$latest" ] && [ "$latest" != "$(cat docker-compose.yml)" ]; then
      echo "Note: a newer docker-compose.yml is available, which passes on more settings from .env."
      echo "  If you haven't changed yours, get it with:"
      echo "  (cd $(pwd) && cp docker-compose.yml docker-compose.yml.bak && curl -fsSL $repo_raw/docker-compose.yml -o docker-compose.yml && docker compose up -d)"
    fi
  fi
  if [ "$build" = 1 ] && [ ! -f Dockerfile ]; then
    echo "Error: --build needs a checkout of the repository (no Dockerfile in $(pwd))." >&2
    exit 1
  fi

  # 3. Make sure nothing else holds the port or the container name. Otherwise
  # the health check below could get its answer from another server (an older
  # install, say) and print a password that server doesn't know.
  local port
  port="$( [ -f .env ] && grep -E '^PORT=' .env | cut -d= -f2 || true)"
  port="${port:-${PORT:-3333}}"
  if [ -z "$(docker compose ps -q --status running 2>/dev/null)" ]; then
    local other
    other="$(docker ps -a -q --filter 'name=^/distral-docs$')"
    case "$(docker compose ps -a -q 2>/dev/null)" in
      *"$other"*) other="" ;; # it's this install's own (stopped) container
    esac
    if [ -n "$other" ]; then
      local other_dir
      other_dir="$(docker inspect --format '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' "$other" 2>/dev/null || true)"
      echo "Error: another Distral Docs container (distral-docs) already exists${other_dir:+, from $other_dir}." >&2
      echo "Stop and remove it first (its data volume is kept): docker rm -f distral-docs" >&2
      echo "Or, to keep using that install, run the installer from its folder${other_dir:+: cd $other_dir && ./install.sh}" >&2
      exit 1
    fi
    local probe=0
    curl -s -o /dev/null --max-time 3 "http://127.0.0.1:${port}/" || probe=$?
    if [ "$probe" != 7 ]; then
      echo "Error: something is already using port ${port}. Stop it, or install on another port: PORT=3334 BASE_URL=http://127.0.0.1:3334 (for a new install)." >&2
      echo "To see what it is: lsof -nP -iTCP:${port} -sTCP:LISTEN   (or: docker ps)" >&2
      exit 1
    fi
  fi

  # 4. First run: write .env with random JWT secret (admin password is set in browser /setup).
  local fresh_install=0
  if [ ! -f .env ]; then
    fresh_install=1
    local jwt_secret
    jwt_secret="$(random_hex 32)"
    # A local install is reachable from this computer only. A public address needs the port open,
    # unless the proxy in front runs here too (then set DISTRAL_BIND=127.0.0.1).
    local bind="${DISTRAL_BIND:-}"
    if [ -z "$bind" ]; then
      if is_local_url "${BASE_URL:-http://127.0.0.1:3333}"; then bind=127.0.0.1; else bind=0.0.0.0; fi
    fi
    cat > .env <<EOF
BASE_URL=${BASE_URL:-http://127.0.0.1:3333}
PORT=${PORT:-3333}
DISTRAL_BIND=${bind}
AUTH_MODE=local
JWT_SECRET=${jwt_secret}
LLM_ASSIST_ENABLED=false
LLM_ASSIST_PROVIDER=none
# Image to run. Pin a release (for example :0.4) to take patches only.
DISTRAL_IMAGE=${DISTRAL_IMAGE:-$default_image}
# A random ID, so that this server is counted once. DISTRAL_TELEMETRY=0 turns that off.
DISTRAL_INSTALL_ID=pending-$(random_hex 16)
EOF
    chmod 600 .env
  elif ! grep -q '^DISTRAL_BIND=' .env; then
    # Installs from before DISTRAL_BIND published the port on every network. Keep that, so an
    # upgrade never cuts off the people or proxy using it.
    append_env "DISTRAL_BIND=${DISTRAL_BIND:-0.0.0.0}"
  fi
  # Keep an opt-out for later upgrades.
  if [ -n "${DISTRAL_TELEMETRY:-}" ] && [ "$DISTRAL_TELEMETRY" != "$(env_setting DISTRAL_TELEMETRY)" ]; then
    append_env "DISTRAL_TELEMETRY=$DISTRAL_TELEMETRY"
  fi
  if opted_out && [ "${DISTRAL_PULL:-1}" != 0 ]; then use_uncounted_image; fi

  # 5. --build makes every later `docker compose` command here use the local build.
  if [ "$build" = 1 ] && ! grep -q '^COMPOSE_FILE=' .env; then
    echo "COMPOSE_FILE=docker-compose.yml:docker-compose.build.yml" >> .env
  fi

  # 6. Start it.
  local counted=0
  if counts_install; then
    counted=1
    echo "When this finishes, the installer tells distral.app: a random ID, the version, and your OS and CPU type."
    echo "  Your country is recorded too, worked out from your IP address. The address itself isn't stored."
    echo "  To opt out, press Ctrl+C and run it again with DISTRAL_TELEMETRY=0. More: https://distral.app/privacy/#install"
  fi
  if [ "$build" = 1 ] || grep -q '^COMPOSE_FILE=.*docker-compose.build.yml' .env; then
    echo "Building Distral Docs from source. This takes several minutes the first time."
    docker compose up -d --build
  elif [ "${DISTRAL_PULL:-1}" = 0 ]; then
    docker compose up -d --pull never
  else
    echo "Pulling the Distral Docs image…"
    if ! docker compose pull && ! pull_from_ghcr; then
      echo "Error: could not pull the image. Check your network, or build from a checkout with ./install.sh --build" >&2
      exit 1
    fi
    docker compose up -d
  fi

  # 7. Wait for it to answer.
  echo "Waiting for Distral Docs to start…"
  for _ in $(seq 1 60); do
    if [ -n "$(docker compose ps -q --status running 2>/dev/null)" ] \
      && curl -sf "http://127.0.0.1:${port}/health" >/dev/null 2>&1; then
      # macOS lets a program on 127.0.0.1 share the port with Docker's listener,
      # and then the browser reaches that program instead of this server.
      local others=""
      if command -v lsof >/dev/null 2>&1; then
        others="$(lsof -nP -iTCP:"${port}" -sTCP:LISTEN 2>/dev/null | awk 'NR>1 {print $1" (pid "$2")"}' \
          | grep -viE '^(com\.docke|docker|vpnkit|orbstack|rootlessk|containerd|limactl|colima|podman|gvproxy)' | sort -u | tr '\n' ' ' || true)"
      fi
      if [ -n "$others" ]; then
        echo "" >&2
        echo "Error: Distral Docs started, but another program is also listening on port ${port}: ${others}" >&2
        echo "Your browser may reach that program instead. Stop it (kill <pid>) and open http://127.0.0.1:${port}/ again." >&2
        exit 1
      fi
      echo ""
      echo "Distral Docs is running."
      echo "  Web reader:   http://127.0.0.1:${port}/"
      echo "  MCP endpoint: http://127.0.0.1:${port}/mcp"
      if [ "$fresh_install" = 1 ]; then
        # The link carries a one-time token, so only someone who can read it here can claim the server.
        local setup_url=""
        setup_url="$(docker compose logs --no-color 2>/dev/null | grep -oE 'https?://[^" ]+/setup(\?token=[^" ]+)?' | tail -n 1 || true)"
        if [ -n "$setup_url" ] && is_local_url "$setup_url"; then
          setup_url="http://127.0.0.1:${port}/setup${setup_url#*/setup}"
        fi
        if [ -n "$setup_url" ]; then
          echo "  Setup:        Open ${setup_url} to create your admin password."
        else
          echo "  Setup:        Run 'docker compose logs' to get your one-time setup link."
        fi
      else
        echo "  Sign in with your admin password (or check $(pwd)/.env if set there)."
      fi
      if [ "$counted" = 1 ]; then report_install "$port"; fi
      echo ""
      echo "Run this installer again at any time to upgrade."
      exit 0
    fi
    sleep 1
  done

  echo "Warning: Distral Docs did not answer within 60s. Check: cd $(pwd) && docker compose logs" >&2
  exit 1
}

is_local_url() {
  case "$1" in
    http://127.0.0.1|http://127.0.0.1[:/]*|https://127.0.0.1|https://127.0.0.1[:/]*) return 0 ;;
    http://localhost|http://localhost[:/]*|https://localhost|https://localhost[:/]*) return 0 ;;
    http://\[::1\]*|https://\[::1\]*) return 0 ;;
    *) return 1 ;;
  esac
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
