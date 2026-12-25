import { Assistant } from './assistant.js';
import { HookReceiver } from './hook-receiver.js';
import { closeOffice, openOffice, type Office, type Scenario as OfficeScenario } from './office.js';
import type { Person } from './person.js';

/**
 * Harborlight, a small company that makes a booking app for boat tours: five people, their
 * chatbots, and their coding agents, all on one Distral server.
 */
export interface World extends Office {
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
  seed: number;
}

export type Scenario = OfficeScenario<World>;

const DOMAIN = 'harborlight.example';

export async function createWorld(seed: number): Promise<World> {
  const hooks = await HookReceiver.start();
  const office = await openOffice('Harborlight', DOMAIN, { handle: 'maya', name: 'Maya Okafor' }, {
    // The webhook receiver runs on this machine.
    WEBHOOKS_ALLOW_PRIVATE_NETWORKS: 'true',
  });
  const { server, owner: maya, addPerson, mintToken } = office;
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

  return {
    ...office,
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
    seed,
  };
}

export async function closeWorld(world: World, keepData: boolean): Promise<void> {
  await closeOffice(world, [world.claude, world.chatgpt, world.claudeCode], keepData);
  await world.hooks.stop();
}
