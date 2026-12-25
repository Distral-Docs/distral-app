import type { Checks } from './checks.js';
import { Assistant } from './assistant.js';
import { HookReceiver } from './hook-receiver.js';
import { IdentityProvider } from './identity-provider.js';
import { Person } from './person.js';
import { ThrowawayServer } from './server.js';

/**
 * Harborlight, a small company that makes a booking app for boat tours: five people, their
 * chatbots, and their coding agents, all on one Distral server.
 */
export interface World {
  server: ThrowawayServer;
  provider: IdentityProvider;
  hooks: HookReceiver;
  /** Founder. Owner. */
  maya: Person;
  /** Engineer. Editor everywhere. */
  tomas: Person;
  /** Designer. Editor everywhere. */
  priya: Person;
  /** Contractor. Writes in sales, reads the handbook, and has no access to anything else. */
  lena: Person;
  /** Investor. Reads, never writes. */
  ken: Person;
  /** Maya's Claude, connected through sign-in. */
  claude: Assistant;
  /** Priya's ChatGPT, connected through sign-in. */
  chatgpt: Assistant;
  /** Tomas's coding agent, on an access token. */
  claudeCode: Assistant;
  /** Pages a scenario deleted on purpose while others still link to them. */
  expectedBrokenLinks: Set<string>;
  /** What the checks after each scenario have already reported. */
  reportedProblems: Set<string>;
  seed: number;
  addPerson(email: string, name: string): Promise<Person>;
  mintToken(label: string, options?: Record<string, unknown>): Promise<{ id: string; token: string }>;
}

export interface Scenario {
  id: string;
  title: string;
  /** Needs Chromium. Left out with --no-browser. */
  browser?: boolean;
  run(world: World, check: Checks): Promise<void>;
}

const DOMAIN = 'harborlight.example';

export async function createWorld(seed: number): Promise<World> {
  const provider = await IdentityProvider.start();
  const hooks = await HookReceiver.start();
  const server = await ThrowawayServer.start({
    AUTH_MODE: 'oidc',
    OIDC_ISSUER_URL: provider.url,
    OIDC_CLIENT_ID: 'distral-simulation',
    OIDC_PROVIDER_NAME: 'Harborlight',
    OIDC_ALLOWED_DOMAINS: DOMAIN,
    EMAIL_TRANSPORT: 'file',
    // The webhook receiver runs on this machine.
    WEBHOOKS_ALLOW_PRIVATE_NETWORKS: 'true',
  });

  const addPerson = async (handle: string, name: string) => {
    const email = `${handle}@${DOMAIN}`;
    provider.add({ email, name });
    const person = new Person(server.url, email, name);
    await person.signIn();
    return person;
  };
  // The first person to sign in owns the server.
  const maya = await addPerson('maya', 'Maya Okafor');
  await maya.must('POST', '/api/admin/users', { email: `ken@${DOMAIN}`, role: 'viewer', display_name: 'Ken Ito' });
  await maya.must('POST', '/api/admin/users', {
    email: `lena@${DOMAIN}`,
    role: 'editor',
    display_name: 'Lena Brandt',
    grants: [
      { workspace: 'sales', access: 'write' },
      { workspace: 'handbook', access: 'read' },
    ],
  });
  const tomas = await addPerson('tomas', 'Tomás Rivera');
  const priya = await addPerson('priya', 'Priya Nair');
  const lena = await addPerson('lena', 'Lena Brandt');
  const ken = await addPerson('ken', 'Ken Ito');

  const mintToken = (label: string, options: Record<string, unknown> = {}) =>
    maya.must<{ id: string; token: string }>('POST', '/api/admin/tokens', { label, ...options });

  return {
    server,
    provider,
    hooks,
    maya,
    tomas,
    priya,
    lena,
    ken,
    claude: await Assistant.withSignIn(server.url, 'Claude', maya.email, 'https://claude.ai/api/mcp/auth_callback'),
    chatgpt: await Assistant.withSignIn(
      server.url,
      'ChatGPT',
      priya.email,
      'https://chatgpt.com/connector_platform_oauth_redirect',
    ),
    claudeCode: await Assistant.withToken(
      server.url,
      'Claude Code',
      (await mintToken('Claude Code', { subject: tomas.email })).token,
    ),
    expectedBrokenLinks: new Set(),
    reportedProblems: new Set(),
    seed,
    addPerson,
    mintToken,
  };
}

export async function closeWorld(world: World, keepData: boolean): Promise<void> {
  await Promise.allSettled([world.claude.close(), world.chatgpt.close(), world.claudeCode.close()]);
  await world.server.halt();
  await world.provider.stop();
  await world.hooks.stop();
  if (!keepData) world.server.remove();
}
