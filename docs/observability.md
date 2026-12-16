# Observability: logs, metrics, readiness and traces

## Logs

The server writes one JSON object per line: info and debug to stdout, warnings and errors to stderr.

```json
{"time":"2026-12-15T23:29:32.863Z","level":"info","msg":"request","request_id":"5cc6…","method":"POST","path":"/api/page","route":"/api/page","status":201,"duration_ms":263.4}
{"time":"2026-12-15T23:29:32.889Z","level":"info","msg":"mcp tool call","request_id":"72cb…","tool":"list_freshness","outcome":"ok","duration_ms":7.5,"subject":"admin","client_id":"pat:bootstrap-env"}
```

- **Request IDs.** Every request gets an ID, returned in the `X-Request-Id` response header and included on every log line written while handling it. If the caller (or a proxy) sends an `X-Request-Id` of 8 to 128 characters from `A-Z a-z 0-9 . _ : -`, it is kept. An `INTERNAL_ERROR` response quotes the same ID, so a user's error report leads straight to the log line with the full error.
- **One access line per request** (`msg: "request"`), with the route pattern, status and duration. `/health`, `/ready` and `/metrics` log at `debug`, so probes don't flood the logs.
- `LOG_LEVEL` = `debug` | `info` (default) | `warn` | `error`.
- `LOG_FORMAT=text` prints readable lines for local development.

## Health and readiness

| Endpoint | Use it for | Checks |
| --- | --- | --- |
| `GET /health` | liveness: restart the container if it fails | the process answers; reports `version` and `commit` |
| `GET /ready` | readiness: send traffic only when it passes | opens the Git repository and runs a query on `index.db`, `state.db` and `auth.db` |

`/ready` returns `200 {"status":"ready","checks":{…}}` or `503 {"status":"not_ready",…}`, naming the check that failed (details go to the log, not the response).

Kubernetes example:

```yaml
livenessProbe:  { httpGet: { path: /health, port: 3333 }, periodSeconds: 30 }
readinessProbe: { httpGet: { path: /ready,  port: 3333 }, periodSeconds: 10 }
```

## Metrics

`GET /metrics` serves Prometheus text. It is **off by default**:

- `METRICS_TOKEN=<16+ characters>` turns it on and requires `Authorization: Bearer <token>` (recommended).
- `METRICS_ENABLED=true` turns it on without a token. Only do this when `/metrics` can't be reached from the internet (for example, a reverse proxy that doesn't forward it).

| Metric | Type | Labels |
| --- | --- | --- |
| `distral_http_requests_total` | counter | `method`, `route` (pattern, e.g. `/api/page`), `status` |
| `distral_http_request_duration_seconds` | histogram | `method`, `route` |
| `distral_mcp_tool_calls_total` | counter | `tool`, `outcome` (`ok` / `error`) |
| `distral_mcp_tool_duration_seconds` | histogram | `tool` |
| `distral_git_write_lock_wait_seconds` | histogram | — time each write waited for the single-writer lock |
| `distral_index_pages`, `distral_index_chunks` | gauge | — |
| `distral_index_db_bytes` | gauge | — `index.db` plus its WAL |
| `distral_build_info` | gauge (1) | `version`, `commit` |
| `distral_process_*`, `distral_nodejs_*` | various | Node.js process metrics (CPU, memory, event-loop lag, GC) |

Prometheus scrape config:

```yaml
scrape_configs:
  - job_name: distral
    authorization: { credentials: "<METRICS_TOKEN>" }
    static_configs: [{ targets: ["distral:3333"] }]
```

Useful alerts: error rate (`status=~"5.."`) over 1%; p95 latency of `/mcp`; `distral_git_write_lock_wait_seconds` p95 over a second (writes are queueing); `/ready` failing.

## Traces (OpenTelemetry)

Off by default. Set an OTLP/HTTP endpoint to turn it on:

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
# optional
OTEL_SERVICE_NAME=distral-docs          # default
OTEL_TRACES_SAMPLER_ARG=0.1             # sample 10% of new traces (default 1)
OTEL_EXPORTER_OTLP_HEADERS=authorization=Bearer%20…
```

Spans:

- one server span per HTTP request, named `METHOD /route`, continuing an incoming W3C `traceparent`;
- `mcp.tool` for each MCP tool call (`mcp.tool.name`);
- `git.commit` for each Git write (`distral.operation`).

The tracing SDK is only loaded when an endpoint is set, so it costs nothing when off. `OTEL_SDK_DISABLED=true` turns it off even with an endpoint.
