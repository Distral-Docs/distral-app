import type { Assistant } from './assistant.js';
import type { Checks } from './checks.js';
import { IdentityProvider } from './identity-provider.js';
import { Person } from './person.js';
import { ThrowawayServer } from './server.js';

/** What every simulated company has: its own throwaway server, and an owner. */
export interface Office {
  server: ThrowawayServer;
  provider: IdentityProvider;
  /** The first person to sign in, who owns the server. */
  owner: Person;
  /** Pages a scenario deleted on purpose while others still link to them. */
  expectedBrokenLinks: Set<string>;
  /** What the checks after each scenario have already reported. */
  reportedProblems: Set<string>;
  addPerson(handle: string, name: string): Promise<Person>;
  mintToken(label: string, options?: Record<string, unknown>): Promise<{ id: string; token: string }>;
}

export interface Scenario<W extends Office> {
  id: string;
  title: string;
  /** Needs Chromium. Left out with --no-browser. */
  browser?: boolean;
  run(world: W, check: Checks): Promise<void>;
}

/** A company, its people and what happens to them. */
export interface Company<W extends Office = Office> {
  name: string;
  /** Each scenario carries on from the one before, so running a later one runs the earlier ones too. */
  continuous?: boolean;
  scenarios: Scenario<W>[];
  /** Markdown for the end of the report: what the numbers don't show. */
  notes?(world: W): string;
  open(seed: number): Promise<W>;
  close(world: W, keepData: boolean): Promise<void>;
}

export async function openOffice(
  company: string,
  domain: string,
  founder: { handle: string; name: string },
  env: Record<string, string> = {},
): Promise<Office> {
  const provider = await IdentityProvider.start();
  const server = await ThrowawayServer.start({
    AUTH_MODE: 'oidc',
    OIDC_ISSUER_URL: provider.url,
    OIDC_CLIENT_ID: 'distral-simulation',
    OIDC_PROVIDER_NAME: company,
    OIDC_ALLOWED_DOMAINS: domain,
    EMAIL_TRANSPORT: 'file',
    ...env,
  });
  const addPerson = async (handle: string, name: string) => {
    const email = `${handle}@${domain}`;
    provider.add({ email, name });
    const person = new Person(server.url, email, name);
    await person.signIn();
    return person;
  };
  const owner = await addPerson(founder.handle, founder.name);
  return {
    server,
    provider,
    owner,
    expectedBrokenLinks: new Set(),
    reportedProblems: new Set(),
    addPerson,
    mintToken: (label, options = {}) => owner.must('POST', '/api/admin/tokens', { label, ...options }),
  };
}

export async function closeOffice(office: Office, assistants: Assistant[], keepData: boolean): Promise<void> {
  await Promise.allSettled(assistants.map((a) => a.close()));
  await office.server.halt();
  await office.provider.stop();
  if (!keepData) office.server.remove();
}
