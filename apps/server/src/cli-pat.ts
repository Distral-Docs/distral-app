import { ScopeSchema, type Scope } from '@distral/shared';
import { AuthStore } from './auth/store.js';
import { createPat } from './auth/tokens.js';
import { loadServerConfig } from './config.js';
import { assertMayLimitToken, featuresFor } from './features.js';

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        out[key] = next;
        i++;
      } else {
        out[key] = 'true';
      }
    }
  }
  return out;
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const label = args.label ?? 'cli-agent';
  const subject = args.subject ?? 'agent@local';
  const scopesRaw = (args.scopes ?? (args.snapshot ? 'knowledge:read' : 'knowledge:read,knowledge:write')).split(',').map((s) => s.trim());
  const scopes: Scope[] = scopesRaw.map((s) => ScopeSchema.parse(s));
  const workspaces = (args.workspaces ?? '*').split(',').map((w) => w.trim()).filter(Boolean);
  const taskPolicyId = args['task-policy'];
  const actorType = args['actor-type'] === 'human' ? 'human' : 'agent';
  const expiresInDays = args['expires-days'] ? Number.parseInt(args['expires-days'], 10) : undefined;

  const config = loadServerConfig(process.env);
  assertMayLimitToken(featuresFor(config), workspaces);
  const store = new AuthStore(config.authDbPath);
  store.init();

  try {
    const created = createPat(store, {
      label,
      subject,
      scopes,
      workspaces,
      taskPolicyId,
      actorType,
      expiresInDays,
      ...(args.snapshot ? { pinnedSnapshotId: args.snapshot } : {}),
    });
    console.log(
      JSON.stringify(
        {
          id: created.id,
          label,
          subject,
          scopes,
          workspaces,
          ...(args.snapshot ? { pinned_snapshot_id: args.snapshot } : {}),
          ...(taskPolicyId ? { task_policy_id: taskPolicyId } : {}),
          token: created.token,
        },
        null,
        2,
      ),
    );
  } finally {
    store.close();
  }
}

main();
