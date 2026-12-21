/**
 * Install links and copy-paste config for connecting coding agents and
 * chatbots to this server's /mcp endpoint. Pure functions, so they are unit
 * tested and work for any hosted or self-hosted URL.
 */

export type ClientId = 'claude-code' | 'cursor' | 'vscode' | 'gemini-cli' | 'chatbots';

export interface ClientSetup {
  id: ClientId;
  label: string;
  /** One-click link that opens the client's own install prompt. */
  installUrl?: string;
  installLabel?: string;
  /** What the snippet is, such as "Terminal" or ".cursor/mcp.json". */
  snippetLabel: string;
  snippet: string;
  note: string;
}

export const SERVER_NAME = 'distral';

/** Base64 of a UTF-8 string, in the browser and in Node. */
function base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function authHeaders(token?: string): Record<string, string> | undefined {
  return token ? { Authorization: `Bearer ${token}` } : undefined;
}

/** Quotes a value for a POSIX shell. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Cursor's documented install link:
 * cursor://anysphere.cursor-deeplink/mcp/install?name=NAME&config=BASE64(JSON of the server entry).
 */
export function cursorInstallUrl(mcpUrl: string, token?: string): string {
  const headers = authHeaders(token);
  const config = headers ? { url: mcpUrl, headers } : { url: mcpUrl };
  const params = new URLSearchParams({ name: SERVER_NAME, config: base64(JSON.stringify(config)) });
  return `cursor://anysphere.cursor-deeplink/mcp/install?${params.toString()}`;
}

export function clientSetups(mcpUrl: string, token?: string): ClientSetup[] {
  const headers = authHeaders(token);
  const authNote = token
    ? 'Uses the token you just created. Anyone with this config can act as that token, so keep it out of shared repos.'
    : 'Signs in with OAuth the first time it connects. Create a token below instead for headless or CI use.';

  const claudeCommand = [
    `claude mcp add --transport http ${SERVER_NAME} ${shellQuote(mcpUrl)}`,
    ...(token ? [`--header ${shellQuote(`Authorization: Bearer ${token}`)}`] : []),
  ].join(' \\\n  ');

  const cursorJson = JSON.stringify(
    { mcpServers: { [SERVER_NAME]: headers ? { url: mcpUrl, headers } : { url: mcpUrl } } },
    null,
    2,
  );

  const vscodeServer = headers ? { type: 'http', url: mcpUrl, headers } : { type: 'http', url: mcpUrl };
  const vscodeCommand = `code --add-mcp ${shellQuote(JSON.stringify({ name: SERVER_NAME, ...vscodeServer }))}`;

  const geminiCommand = [
    `gemini mcp add --transport http ${SERVER_NAME} ${shellQuote(mcpUrl)}`,
    ...(token ? [`--header ${shellQuote(`Authorization: Bearer ${token}`)}`] : []),
  ].join(' \\\n  ');

  return [
    {
      id: 'claude-code',
      label: 'Claude Code',
      snippetLabel: 'Terminal',
      snippet: token
        ? claudeCommand
        : `${claudeCommand}\n\n# Or install the official plugin, which adds Distral skills:\n# /plugin marketplace add Distral-Docs/distral-plugin\n# /plugin install distral-docs@distral`,
      note: authNote,
    },
    {
      id: 'cursor',
      label: 'Cursor',
      installUrl: cursorInstallUrl(mcpUrl, token),
      installLabel: 'Add to Cursor',
      snippetLabel: '.cursor/mcp.json',
      snippet: cursorJson,
      note: authNote,
    },
    {
      id: 'vscode',
      label: 'VS Code',
      snippetLabel: 'Terminal',
      snippet: vscodeCommand,
      note: `${authNote} Or run "MCP: Add Server", choose HTTP, and paste the URL.`,
    },
    {
      id: 'gemini-cli',
      label: 'Gemini CLI',
      snippetLabel: 'Terminal',
      snippet: token
        ? geminiCommand
        : `${geminiCommand}\n\n# Or install the official extension (adds Distral skills and instructions):\n# gemini extensions install https://github.com/Distral-Docs/distral-plugin`,
      note: token
        ? authNote
        : `${authNote} Run /mcp auth distral inside Gemini CLI to complete OAuth sign-in.`,
    },
    {
      id: 'chatbots',
      label: 'Claude & ChatGPT',
      snippetLabel: 'Connector URL',
      snippet: mcpUrl,
      note:
        'Add a custom connector and paste this URL; both sign in with OAuth. The server must be reachable on public HTTPS.',
    },
  ];
}
