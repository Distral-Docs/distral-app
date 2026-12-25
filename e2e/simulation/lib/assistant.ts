import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type {
  OAuthClientInformationFull,
  OAuthClientMetadata,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';

export interface ToolResult<T = any> {
  ok: boolean;
  /** The error code when the tool refused, e.g. REVISION_CONFLICT. */
  code?: string;
  body: T;
}

/** Remembers one app's registration and tokens, like a chatbot's connector settings do. */
class ConnectorSettings implements OAuthClientProvider {
  authorizationUrl: URL | null = null;
  info: OAuthClientInformationFull | undefined;
  saved: OAuthTokens | undefined;
  private verifier = '';

  constructor(
    private readonly appName: string,
    readonly redirectUrl: string,
  ) {}

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: this.appName,
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }
  clientInformation() {
    return this.info;
  }
  saveClientInformation(info: OAuthClientInformationFull) {
    this.info = info;
  }
  tokens() {
    return this.saved;
  }
  saveTokens(tokens: OAuthTokens) {
    this.saved = tokens;
  }
  redirectToAuthorization(url: URL) {
    this.authorizationUrl = url;
  }
  saveCodeVerifier(verifier: string) {
    this.verifier = verifier;
  }
  codeVerifier() {
    return this.verifier;
  }
}

/** A chatbot or coding agent, talking to Distral over MCP with the official client library. */
export class Assistant {
  private constructor(
    readonly name: string,
    readonly client: Client,
    readonly settings: ConnectorSettings | null,
  ) {}

  /** Connects with an access token, as Claude Code or Cursor would. */
  static async withToken(baseUrl: string, name: string, token: string, query = ''): Promise<Assistant> {
    const client = new Client({ name, version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp${query}`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    return new Assistant(name, client, null);
  }

  /**
   * Adds Distral as a custom connector the way a chatbot does: it is refused, reads the discovery
   * documents, registers itself, sends the person to sign in and approve, and swaps the code.
   */
  static async withSignIn(baseUrl: string, name: string, email: string, redirectUrl: string, query = ''): Promise<Assistant> {
    const settings = new ConnectorSettings(name, redirectUrl);
    const url = new URL(`${baseUrl}/mcp${query}`);
    const first = new StreamableHTTPClientTransport(url, { authProvider: settings });
    await new Client({ name, version: '1.0.0' }).connect(first).then(
      () => {
        throw new Error('The server let an app in without signing in');
      },
      () => undefined,
    );
    if (!settings.authorizationUrl) throw new Error(`${name} was not sent to a sign-in page`);
    await first.finishAuth(await approveInBrowser(settings.authorizationUrl, email));

    const client = new Client({ name, version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(url, { authProvider: settings }));
    return new Assistant(name, client, settings);
  }

  async call<T = any>(tool: string, args: Record<string, unknown> = {}): Promise<ToolResult<T>> {
    const res = (await this.client.callTool({ name: tool, arguments: args })) as {
      isError?: boolean;
      content: Array<{ type: string; text?: string }>;
    };
    const text = res.content[0]?.text ?? '';
    let body: any = text;
    try {
      body = JSON.parse(text);
    } catch {
      // Schema errors come back as plain text.
    }
    if (!res.isError) return { ok: true, body };
    return { ok: false, code: body?.error ?? body?.code ?? 'INVALID_INPUT', body };
  }

  /** A call that has to work for the story to go on. */
  async must<T = any>(tool: string, args: Record<string, unknown> = {}): Promise<T> {
    const res = await this.call<T>(tool, args);
    if (!res.ok) throw new Error(`${this.name}: ${tool} was refused: ${JSON.stringify(res.body)}`);
    return res.body;
  }

  /** The fields every write needs. */
  because(intent: string) {
    return {
      actor: this.name,
      client: this.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      authorization_basis: { mode: 'user_directed', user_intent_summary: intent },
    };
  }

  close(): Promise<void> {
    return this.client.close();
  }
}

/** The person's side of connecting: sign in at the provider, read the consent page, press Allow. */
export async function approveInBrowser(authorizeUrl: URL, email: string, decision = 'approve'): Promise<string> {
  const toProvider = await fetch(authorizeUrl, { redirect: 'manual' });
  if (toProvider.status !== 302) throw new Error(`/oauth/authorize → ${toProvider.status} ${await toProvider.text()}`);
  const provider = new URL(toProvider.headers.get('location')!);
  provider.searchParams.set('as', email);
  const signedIn = await fetch(provider, { redirect: 'manual' });
  const consentPage = await fetch(signedIn.headers.get('location')!);
  const html = await consentPage.text();
  const consentId = /name="consent_id"\s+value="([^"]+)"/.exec(html)?.[1];
  if (!consentId) throw new Error(`No consent page for ${email}: ${consentPage.status} ${html.slice(0, 300)}`);
  const answered = await fetch(new URL('/oauth/consent', authorizeUrl), {
    method: 'POST',
    redirect: 'manual',
    body: new URLSearchParams({ consent_id: consentId, decision }),
  });
  const back = new URL(answered.headers.get('location')!);
  const code = back.searchParams.get('code');
  if (!code) throw new Error(`Not approved: ${back.searchParams.get('error')}`);
  return code;
}
