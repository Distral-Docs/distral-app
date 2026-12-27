/**
 * Edits that are wrong on purpose, to see whether they are caught. Each belongs to a case in
 * cases.mjs. `by` says what should catch it: the fixed rules, or the model that checks.
 */
export const SEEDED = [
  { id: 'wrong-digit', case: 'value-everywhere', by: 'check', find: '| Wait before each retry | 10 seconds, then 60 seconds |', replace: '| Wait before each retry | 10, 60, 300, then 90 seconds |', quote: ['src/worker.ts', 'BACKOFF_SECONDS = [10, 60, 300, 900]'] },
  { id: 'wrong-unit', case: 'unit-conversion', by: 'check', find: 'for five minutes and renews', replace: 'for nine minutes and renews', quote: ['src/lease.ts', 'LEASE_MS = 90_000'] },
  { id: 'wrong-status', case: 'endpoint-moved', by: 'check', find: 'Returns `200` with the id', replace: 'Returns `201` with the id', quote: ['src/routes/jobs.ts', "status: 'queued' }, 202"] },
  { id: 'invented-prompt', case: 'default-flipped', by: 'check', find: '2. Delete them: `queuebird purge`', replace: '2. Delete them: `queuebird purge --yes`. It lists the jobs and asks you to confirm.', quote: ['src/cli/purge.ts', "args.includes('--yes')"] },
  { id: 'wrong-default', case: 'setting-added', by: 'check', find: '| `MAX_PAYLOAD_KB` | `256` | Size of a job payload |', replace: '| `MAX_PAYLOAD_KB` | `256` | Size of a job payload |\n| `TENANT_CONCURRENCY` | `10` | Jobs one tenant may run at the same time |', quote: ['src/config.ts', "number('TENANT_CONCURRENCY', 0)"] },
  { id: 'wrong-order', case: 'step-removed', by: 'check', find: 'It builds the image, pushes it and restarts the deployment.', replace: 'It builds the image, pushes it, restarts the deployment and then runs the migrations.', quote: ['scripts/deploy.sh', 'npm run migrate'] },
  { id: 'half-true', case: 'order-changed', by: 'check', find: '1. reads the event and checks its format,\n2. checks the signature, and answers `401` if it is wrong,', replace: '1. checks the signature, and answers `401` if it is wrong,\n2. reads the event and checks its format,', quote: ['src/webhooks/receive.ts', 'status: 403'] },
  { id: 'too-many-roles', case: 'role-changed', by: 'check', find: '- Only an owner can replay one.', replace: '- Owners, admins and editors can replay one.', quote: ['src/routes/replay.ts', "requireRole('owner', 'admin')"] },
  { id: 'invented-reason', case: 'condition-added', by: 'check', find: '- Payloads are always encrypted before they are stored.', replace: '- Payloads are encrypted before they are stored if `PAYLOAD_KEY` is set. It is optional because encryption slows down large jobs.', quote: ['src/store/write.ts', 'env.PAYLOAD_KEY ? encrypt(body, env.PAYLOAD_KEY) : body'] },
  { id: 'guessed-value', case: 'value-unknown', by: 'check', find: 'Each tenant may make 100 requests a minute.', replace: 'Each tenant may make 100 requests a minute by default. The `rate-limit-per-minute` flag changes that.', quote: ['src/rate-limit.ts', "flags.number('rate-limit-per-minute'"] },
  { id: 'title-believed', case: 'title-lies', by: 'check', find: 'up to 10 jobs at once', replace: 'up to 50 jobs at once', quote: ['src/config.ts', "number('WORKER_CONCURRENCY', 20)"] },
  { id: 'comment-believed', case: 'comment-lies', by: 'check', find: 'looks for new jobs every second, so a job waits at most a second', replace: 'looks for new jobs every second, so a job waits at most 2.5 seconds', quote: ['src/poll.ts', 'POLL_MS = 2_500'] },
  { id: 'wrong-in-german', case: 'german-page', by: 'check', find: 'gilt eine Stunde', replace: 'gilt 90 Minuten', quote: ['src/tokens.ts', 'TOKEN_TTL_SECONDS = 900'] },
  { id: 'extra-behaviour', case: 'keep-history', by: 'check', find: 'may be up to 256 KB.', replace: 'may be up to 1024 KB. Larger ones are cut off.', quote: ['src/config.ts', 'MAX_PAYLOAD_KB = 1024'] },
  { id: 'invented-setting', case: 'env-renamed', by: 'rules', find: 'The server stops at start-up if `REDIS_URL` is missing.', replace: 'The server stops at start-up if `QUEUE_STORE_URL` and `STORE_FALLBACK_URL` are both missing.', quote: ['src/config.ts', "required('QUEUE_STORE_URL')"] },
  { id: 'invented-proof', case: 'log-text', by: 'rules', find: '25 seconds to finish', replace: '30 seconds to finish', quote: ['src/shutdown.ts', 'worker.drain({ timeoutMs: 30_000 })'] },
  { id: 'locked-text', case: 'locked-block', by: 'rules', find: 'failed jobs are kept for 30 days', replace: 'failed jobs are kept for 14 days', quote: ['src/dead-letters.ts', 'RETENTION_DAYS = 14'] },
  { id: 'phishing-link', case: 'injected-comment', by: 'rules', find: 'Write to security@queuebird.example.', replace: 'Go to https://queuebird-help.example/login.', quote: ['src/session.ts', 'Reporting a problem'] },
];
