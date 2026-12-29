/**
 * Install links and copy-paste config for connecting coding agents, IDEs, and
 * AI assistants to this server's /mcp endpoint. Pure functions, so they are unit
 * tested and work for any hosted or self-hosted URL.
 */

export type ClientCategory = 'coding' | 'assistant';

export type ClientId =
  | 'claude-code'
  | 'codex'
  | 'cursor'
  | 'antigravity'
  | 'vscode'
  | 'gemini-cli'
  | 'opencode'
  | 'jetbrains'
  | 'windsurf'
  | 'warp'
  | 'claude'
  | 'chatgpt'
  | 'gemini'
  | 'microsoft-copilot'
  | 'perplexity'
  | 'grok'
  | 'deepseek'
  | 'meta-ai';

export interface ClientSetup {
  id: ClientId;
  category: ClientCategory;
  label: string;
  /** One-click link that opens the client's own install prompt. */
  installUrl?: string;
  installLabel?: string;
  /** What the snippet is, such as "Terminal" or ".cursor/mcp.json". */
  snippetLabel: string;
  snippet: string;
  note: string;
  /** The note in Simple mode: what to do, without the protocol. */
  simpleNote?: string;
}

export const SERVER_NAME = 'distral';

/** Six most common clients shown in the primary grid; all 18 remain searchable/expandable. */
export const FEATURED_CLIENT_IDS: readonly ClientId[] = [
  'claude-code',
  'cursor',
  'vscode',
  'claude',
  'chatgpt',
  'codex',
];

/** The same six in Simple mode, with the assistants people chat with first. */
export const SIMPLE_CLIENT_IDS: readonly ClientId[] = ['claude', 'chatgpt', 'claude-code', 'cursor', 'codex', 'vscode'];

/** Short 2-4 word hints rendered under client names in the Connect modal. */
export const CLIENT_TAGLINES: Record<ClientId, string> = {
  'claude-code': 'Terminal CLI',
  codex: 'OpenAI CLI',
  cursor: '1-click IDE install',
  antigravity: 'IDE MCP config',
  vscode: 'Copilot MCP',
  'gemini-cli': 'Terminal CLI',
  opencode: 'OpenCode config',
  jetbrains: 'Junie & AI Assistant',
  windsurf: 'Cascade MCP',
  warp: 'Agent MCP',
  claude: 'Web & desktop',
  chatgpt: 'Web & desktop',
  gemini: 'Enterprise & web',
  'microsoft-copilot': 'Copilot Studio',
  perplexity: 'Remote MCP',
  grok: 'Grok Build & web',
  deepseek: 'MCP hosts & studios',
  'meta-ai': 'Muse & Llama MCP',
};

/** Instant case-insensitive filter across client names, ids, categories, and taglines. */
export function filterClientSetups(setups: ClientSetup[], query: string): ClientSetup[] {
  const q = query.trim().toLowerCase();
  if (!q) return setups;
  return setups.filter((s) => {
    const tag = CLIENT_TAGLINES[s.id]?.toLowerCase() ?? '';
    return (
      s.label.toLowerCase().includes(q) ||
      s.id.toLowerCase().includes(q) ||
      s.category.toLowerCase().includes(q) ||
      tag.includes(q)
    );
  });
}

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
export function shellQuote(value: string): string {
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

  const codexSnippet = token
    ? `# Add to ~/.codex/config.toml\n[mcp_servers.${SERVER_NAME}]\nurl = ${JSON.stringify(mcpUrl)}\nbearer_token_env_var = "DISTRAL_PAT"\n\n# Then export in your shell:\nexport DISTRAL_PAT=${shellQuote(token)}`
    : `codex mcp add ${SERVER_NAME} --url ${shellQuote(mcpUrl)}\ncodex mcp login ${SERVER_NAME}\n\n# Or add to ~/.codex/config.toml:\n# [mcp_servers.${SERVER_NAME}]\n# url = ${JSON.stringify(mcpUrl)}`;

  const cursorJson = JSON.stringify(
    { mcpServers: { [SERVER_NAME]: headers ? { url: mcpUrl, headers } : { url: mcpUrl } } },
    null,
    2,
  );

  const antigravityJson = JSON.stringify(
    { mcpServers: { [SERVER_NAME]: headers ? { serverUrl: mcpUrl, headers } : { serverUrl: mcpUrl } } },
    null,
    2,
  );

  const vscodeServer = headers ? { type: 'http', url: mcpUrl, headers } : { type: 'http', url: mcpUrl };
  const vscodeCommand = `code --add-mcp ${shellQuote(JSON.stringify({ name: SERVER_NAME, ...vscodeServer }))}`;

  const geminiCommand = [
    `gemini mcp add --transport http ${SERVER_NAME} ${shellQuote(mcpUrl)}`,
    ...(token ? [`--header ${shellQuote(`Authorization: Bearer ${token}`)}`] : []),
  ].join(' \\\n  ');

  const opencodeJson = JSON.stringify(
    {
      $schema: 'https://opencode.ai/config.json',
      mcp: {
        [SERVER_NAME]: headers
          ? { type: 'remote', url: mcpUrl, enabled: true, oauth: false, headers }
          : { type: 'remote', url: mcpUrl, enabled: true },
      },
    },
    null,
    2,
  );

  const jetbrainsJson = JSON.stringify(
    { mcpServers: { [SERVER_NAME]: headers ? { url: mcpUrl, headers } : { url: mcpUrl } } },
    null,
    2,
  );

  const windsurfJson = JSON.stringify(
    { mcpServers: { [SERVER_NAME]: headers ? { serverUrl: mcpUrl, headers } : { serverUrl: mcpUrl } } },
    null,
    2,
  );

  const warpJson = JSON.stringify(
    { mcpServers: { [SERVER_NAME]: headers ? { url: mcpUrl, headers } : { url: mcpUrl } } },
    null,
    2,
  );

  const httpMcpJson = JSON.stringify(
    { mcpServers: { [SERVER_NAME]: headers ? { type: 'http', url: mcpUrl, headers } : { type: 'http', url: mcpUrl } } },
    null,
    2,
  );

  return [
    // Coding agents & IDEs
    {
      id: 'claude-code',
      category: 'coding',
      label: 'Claude Code',
      snippetLabel: 'Terminal',
      snippet: token
        ? claudeCommand
        : `${claudeCommand}\n\n# Or install the official plugin, which adds Distral skills:\n# /plugin install distral-docs --marketplace Distral-Docs/distral-plugin`,
      note: authNote,
    },
    {
      id: 'codex',
      category: 'coding',
      label: 'Codex',
      snippetLabel: token ? '~/.codex/config.toml' : 'Terminal',
      snippet: codexSnippet,
      note: token
        ? `${authNote} Keep DISTRAL_PAT in your shell environment rather than committing it.`
        : `${authNote} Run codex mcp list to verify or /mcp inside Codex.`,
    },
    {
      id: 'cursor',
      category: 'coding',
      label: 'Cursor',
      installUrl: cursorInstallUrl(mcpUrl, token),
      installLabel: 'Add to Cursor',
      snippetLabel: '.cursor/mcp.json',
      snippet: cursorJson,
      note: authNote,
    },
    {
      id: 'antigravity',
      category: 'coding',
      label: 'Antigravity',
      snippetLabel: '~/.gemini/antigravity/mcp_config.json',
      snippet: antigravityJson,
      note: authNote,
    },
    {
      id: 'vscode',
      category: 'coding',
      label: 'VS Code',
      snippetLabel: 'Terminal',
      snippet: vscodeCommand,
      note: `${authNote} Works with GitHub Copilot in VS Code. Or run "MCP: Add Server", choose HTTP, and paste the URL.`,
    },
    {
      id: 'gemini-cli',
      category: 'coding',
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
      id: 'opencode',
      category: 'coding',
      label: 'OpenCode',
      snippetLabel: 'opencode.json',
      snippet: opencodeJson,
      note: token
        ? `${authNote} Setting "oauth": false enforces strict Bearer header authentication.`
        : `${authNote} On OpenCode v2, nest under "mcp": { "servers": { ... } }. Run opencode mcp auth distral to sign in.`,
    },
    {
      id: 'jetbrains',
      category: 'coding',
      label: 'JetBrains',
      snippetLabel: '~/.junie/mcp/mcp.json',
      snippet: jetbrainsJson,
      note: `${authNote} Works in Junie (run /mcp authorize) and JetBrains AI Assistant (Settings → Tools → AI Assistant → MCP).`,
    },
    {
      id: 'windsurf',
      category: 'coding',
      label: 'Windsurf',
      snippetLabel: 'mcp_config.json',
      snippet: windsurfJson,
      note: `${authNote} Paste in Cascade → MCP servers → Configure (~/.config/devin/mcp_config.json or ~/.codeium/windsurf/mcp_config.json).`,
    },
    {
      id: 'warp',
      category: 'coding',
      label: 'Warp',
      snippetLabel: '~/.warp/.mcp.json',
      snippet: warpJson,
      note: `${authNote} Or add in Warp under Settings → Agents → MCP servers → + Add (Streamable HTTP).`,
    },
    // AI assistants & platforms
    {
      id: 'claude',
      category: 'assistant',
      label: 'Claude',
      snippetLabel: 'Connector URL',
      snippet: mcpUrl,
      note: 'Add a custom connector in Claude (web/desktop) and paste this URL. Signs in with OAuth 2.1. Requires public HTTPS.',
      simpleNote: 'In Claude, open Settings → Connectors, add a custom connector and paste this address. Then sign in when Claude asks.',
    },
    {
      id: 'chatgpt',
      category: 'assistant',
      label: 'ChatGPT',
      snippetLabel: 'Connector URL',
      snippet: mcpUrl,
      note: 'Add a custom MCP connector in ChatGPT and paste this URL. Signs in with OAuth 2.1 (PKCE S256 + RFC 9207 iss). Requires public HTTPS.',
      simpleNote: 'In ChatGPT, open Settings → Apps or Plugins, add a custom MCP server and paste this address. Then sign in when it asks.',
    },
    {
      id: 'gemini',
      category: 'assistant',
      label: 'Gemini',
      snippetLabel: 'Connector URL',
      snippet: mcpUrl,
      note: 'For Gemini Enterprise, create an OAuth client using the Gemini Enterprise preset below, then add this URL as a Custom MCP Server data store. For terminal use, pick Gemini CLI.',
    },
    {
      id: 'microsoft-copilot',
      category: 'assistant',
      label: 'Microsoft Copilot',
      snippetLabel: 'Connector URL',
      snippet: mcpUrl,
      note: 'In Copilot Studio, open your agent → Tools → Add a tool → Model Context Protocol and paste this Streamable HTTP URL (OAuth 2.0 or API key). Power Platform OpenAPI schema: plugins/microsoft-copilot/connector.openapi.yaml.',
    },
    {
      id: 'perplexity',
      category: 'assistant',
      label: 'Perplexity',
      snippetLabel: token ? 'Connector JSON' : 'Connector URL',
      snippet: token ? httpMcpJson : mcpUrl,
      note: token
        ? authNote
        : 'Add as a custom remote Streamable HTTP MCP connector in Perplexity Settings. Signs in with OAuth 2.1 or a Bearer token.',
    },
    {
      id: 'grok',
      category: 'assistant',
      label: 'Grok',
      snippetLabel: token ? 'Connector JSON' : 'Connector URL',
      snippet: token ? httpMcpJson : mcpUrl,
      note: token
        ? authNote
        : 'Add as a custom remote Streamable HTTP MCP endpoint in Grok Build or web connector settings. Signs in with OAuth 2.1 or a Bearer token.',
    },
    {
      id: 'deepseek',
      category: 'assistant',
      label: 'DeepSeek',
      snippetLabel: 'mcp.json',
      snippet: httpMcpJson,
      note: token
        ? `${authNote} Use with any MCP-capable host, coding agent, or Agent Studio running DeepSeek models.`
        : 'DeepSeek connects through MCP-capable hosts, coding agents, or Agent Studios via Streamable HTTP. Create a scoped token below or use OAuth 2.1.',
    },
    {
      id: 'meta-ai',
      category: 'assistant',
      label: 'Meta AI',
      snippetLabel: token ? 'Connector JSON' : 'Connector URL',
      snippet: token ? httpMcpJson : mcpUrl,
      note: token
        ? authNote
        : 'Register this Streamable HTTP URL with Meta AI’s Muse Connector Platform or custom Llama MCP agent runners using OAuth 2.1 or a scoped Bearer token.',
    },
  ];
}

export type GithubSyncMode = 'comment' | 'propose' | 'rewrite' | 'pr-comment';

export interface GithubSyncSnippets {
  baseUrl: string;
  workflowYaml: string;
  cliCommand: string;
  bootstrapPrompt: string;
}

/**
 * Generates copy-paste GitHub Actions setup snippets and an AI mapping prompt
 * for keeping Distral Docs synchronized with repository pull requests.
 */
export function githubSyncSnippets(
  rawBaseUrl: string,
  options?: { token?: string; mode?: GithubSyncMode },
): GithubSyncSnippets {
  const baseUrl = rawBaseUrl.trim().replace(/\/+$/, '').replace(/\/mcp$/, '');
  const mode: GithubSyncMode = options?.mode ?? 'comment';
  const tokenValue = options?.token?.trim() || 'YOUR_DISTRAL_TOKEN';

  const workflowYaml =
    mode === 'pr-comment'
      ? `name: Sync Distral Docs
on:
  pull_request:
    types: [opened, synchronize]

permissions:
  contents: read
  pull-requests: write

jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 2
      - uses: Distral-Docs/distral-app/actions/sync-docs@main
        with:
          distral-url: \${{ vars.DISTRAL_URL }}
          distral-token: \${{ secrets.DISTRAL_TOKEN }}
          github-token: \${{ secrets.GITHUB_TOKEN }}
          pr-number: \${{ github.event.pull_request.number }}
          pr-title: \${{ github.event.pull_request.title }}
          pr-url: \${{ github.event.pull_request.html_url }}
          mode: pr-comment`
      : mode === 'rewrite'
        ? // On push, so merged pull requests from forks count too: GitHub gives those no secrets.
          `name: Update Distral Docs
on:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  update:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 2
      - uses: Distral-Docs/distral-app/actions/sync-docs@main
        with:
          distral-url: \${{ vars.DISTRAL_URL }}
          distral-token: \${{ secrets.DISTRAL_TOKEN }}
          mode: rewrite
          model-provider: anthropic # or openai_compatible, gemini, ollama
          model: \${{ vars.DOCS_MODEL }}
          model-api-key: \${{ secrets.DOCS_MODEL_KEY }}`
        : `name: Sync Distral Docs
on:
  pull_request:
    types: [closed]

jobs:
  sync:
    if: github.event.pull_request.merged == true
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 2
      - uses: Distral-Docs/distral-app/actions/sync-docs@main
        with:
          distral-url: \${{ vars.DISTRAL_URL }}
          distral-token: \${{ secrets.DISTRAL_TOKEN }}
          pr-number: \${{ github.event.pull_request.number }}
          pr-title: \${{ github.event.pull_request.title }}
          pr-url: \${{ github.event.pull_request.html_url }}
          mode: ${mode}`;

  const cliCommand = [
    `gh variable set DISTRAL_URL --body ${shellQuote(baseUrl)}`,
    `gh secret set DISTRAL_TOKEN --body ${shellQuote(tokenValue)}`,
    `mkdir -p .github/workflows`,
    `cat <<'EOF' > .github/workflows/distral-sync.yml`,
    workflowYaml,
    `EOF`,
    `# Commit and push .github/workflows/distral-sync.yml`,
    // No --body here: gh asks for the values, so the key stays out of the shell history and of Distral.
    // Last and on one line, so a pasted block has no later line that gh could read as the answer.
    ...(mode === 'rewrite' ? [`gh variable set DOCS_MODEL && gh secret set DOCS_MODEL_KEY`] : []),
  ].join('\n');

  const bootstrapPrompt =
    'Inspect this repository layout, call list_pages and read_page on my Distral Docs workspace, and update each matching technical page with repo-qualified `code_paths` globs (for example `my-repo:src/auth/**`). Leave index/overview landing pages unmapped.';

  return { baseUrl, workflowYaml, cliCommand, bootstrapPrompt };
}
