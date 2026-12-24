import fs from 'node:fs';
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';
import type { DatabaseSync } from 'node:sqlite';

const LATENCY_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];

/**
 * Prometheus metrics for one server instance. Each app gets its own registry,
 * so tests that start several apps don't collide.
 */
export class DistralMetrics {
  readonly registry = new Registry();
  readonly httpRequests: Counter<'method' | 'route' | 'status'>;
  readonly httpDuration: Histogram<'method' | 'route'>;
  readonly mcpToolCalls: Counter<'tool' | 'outcome'>;
  readonly mcpToolDuration: Histogram<'tool'>;
  readonly writeLockWait: Histogram;

  constructor(deps: {
    version: string;
    commit: string | null;
    indexDb: DatabaseSync;
    indexDbPath: string;
    defaultMetrics?: boolean;
  }) {
    const registers = [this.registry];
    if (deps.defaultMetrics !== false) collectDefaultMetrics({ register: this.registry, prefix: 'distral_' });

    new Gauge({
      name: 'distral_build_info',
      help: 'Always 1; labels carry the running version and commit.',
      labelNames: ['version', 'commit'],
      registers,
    }).set({ version: deps.version, commit: deps.commit ?? 'unknown' }, 1);

    this.httpRequests = new Counter({
      name: 'distral_http_requests_total',
      help: 'HTTP requests by method, route pattern and status code.',
      labelNames: ['method', 'route', 'status'],
      registers,
    });
    this.httpDuration = new Histogram({
      name: 'distral_http_request_duration_seconds',
      help: 'HTTP request latency by method and route pattern.',
      labelNames: ['method', 'route'],
      buckets: LATENCY_BUCKETS,
      registers,
    });
    this.mcpToolCalls = new Counter({
      name: 'distral_mcp_tool_calls_total',
      help: 'MCP tool calls by tool and outcome (ok or error).',
      labelNames: ['tool', 'outcome'],
      registers,
    });
    this.mcpToolDuration = new Histogram({
      name: 'distral_mcp_tool_duration_seconds',
      help: 'MCP tool call latency by tool.',
      labelNames: ['tool'],
      buckets: LATENCY_BUCKETS,
      registers,
    });
    this.writeLockWait = new Histogram({
      name: 'distral_git_write_lock_wait_seconds',
      help: 'Time writes waited for the single-writer Git lock.',
      buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 15, 60],
      registers,
    });

    const count = (sql: string): number => {
      try {
        return Number((deps.indexDb.prepare(sql).get() as { n: number }).n);
      } catch {
        return 0;
      }
    };
    new Gauge({
      name: 'distral_index_pages',
      help: 'Wiki pages in the search index.',
      registers,
      collect() {
        this.set(count('SELECT COUNT(*) AS n FROM pages WHERE is_raw = 0'));
      },
    });
    new Gauge({
      name: 'distral_index_chunks',
      help: 'Searchable chunks in the search index.',
      registers,
      collect() {
        this.set(count('SELECT COUNT(*) AS n FROM chunks'));
      },
    });
    new Gauge({
      name: 'distral_index_db_bytes',
      help: 'Size of index.db on disk, including its WAL file.',
      registers,
      collect() {
        let size = 0;
        for (const f of [deps.indexDbPath, `${deps.indexDbPath}-wal`]) {
          try {
            size += fs.statSync(f).size;
          } catch {
            // not there
          }
        }
        this.set(size);
      },
    });
  }

  /** Live collaboration: open page connections and live documents, read at scrape time. */
  watchLive(source: { connections(): number; rooms(): number }): void {
    new Gauge({
      name: 'distral_live_connections',
      help: 'Open live page connections (readers and editors).',
      registers: [this.registry],
      collect() {
        this.set(source.connections());
      },
    });
    new Gauge({
      name: 'distral_live_documents',
      help: 'Live documents loaded in memory (pages someone is editing, or did in the last minute).',
      registers: [this.registry],
      collect() {
        this.set(source.rooms());
      },
    });
  }

}
