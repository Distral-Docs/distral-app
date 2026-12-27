import { describe, expect, it } from 'vitest';
import { clientSetups, cursorInstallUrl, githubSyncSnippets } from '../src/ui/connect-clients';

const URL_ = 'https://docs.example.com/mcp';

function decodeCursorConfig(link: string) {
  const u = new URL(link);
  expect(u.protocol).toBe('cursor:');
  expect(u.host).toBe('anysphere.cursor-deeplink');
  expect(u.pathname).toBe('/mcp/install');
  expect(u.searchParams.get('name')).toBe('distral');
  return JSON.parse(Buffer.from(u.searchParams.get('config')!, 'base64').toString('utf8'));
}

describe('connect clients', () => {
  it('builds a Cursor install link for OAuth sign-in', () => {
    expect(decodeCursorConfig(cursorInstallUrl(URL_))).toEqual({ url: URL_ });
  });

  it('puts a token in the Cursor link only when one is given', () => {
    expect(decodeCursorConfig(cursorInstallUrl(URL_, 'dst_pat_abc'))).toEqual({
      url: URL_,
      headers: { Authorization: 'Bearer dst_pat_abc' },
    });
  });

  it('gives coding agent/IDE and AI assistant setups for any URL', () => {
    const setups = clientSetups('http://127.0.0.1:3333/mcp');
    const coding = setups.filter((s) => s.category === 'coding').map((s) => s.id);
    const assistants = setups.filter((s) => s.category === 'assistant').map((s) => s.id);

    expect(coding).toEqual([
      'claude-code',
      'codex',
      'cursor',
      'antigravity',
      'vscode',
      'gemini-cli',
      'opencode',
      'jetbrains',
      'windsurf',
      'warp',
    ]);
    expect(assistants).toEqual([
      'claude',
      'chatgpt',
      'gemini',
      'microsoft-copilot',
      'perplexity',
      'grok',
      'deepseek',
      'meta-ai',
    ]);

    const claude = setups.find((s) => s.id === 'claude-code')!;
    expect(claude.snippet).toContain("claude mcp add --transport http distral 'http://127.0.0.1:3333/mcp'");
    expect(claude.snippet).not.toContain('Authorization');
    expect(claude.snippet).toContain('/plugin install distral-docs --marketplace Distral-Docs/distral-plugin');

    const codex = setups.find((s) => s.id === 'codex')!;
    expect(codex.snippet).toContain("codex mcp add distral --url 'http://127.0.0.1:3333/mcp'");
    expect(codex.snippet).toContain('codex mcp login distral');

    const cursor = setups.find((s) => s.id === 'cursor')!;
    expect(JSON.parse(cursor.snippet)).toEqual({ mcpServers: { distral: { url: 'http://127.0.0.1:3333/mcp' } } });

    const antigravity = setups.find((s) => s.id === 'antigravity')!;
    expect(JSON.parse(antigravity.snippet)).toEqual({
      mcpServers: { distral: { serverUrl: 'http://127.0.0.1:3333/mcp' } },
    });

    const vscode = setups.find((s) => s.id === 'vscode')!;
    const json = vscode.snippet.replace(/^code --add-mcp '/, '').replace(/'$/, '');
    expect(JSON.parse(json)).toEqual({ name: 'distral', type: 'http', url: 'http://127.0.0.1:3333/mcp' });

    const gemini = setups.find((s) => s.id === 'gemini-cli')!;
    expect(gemini.snippet).toContain("gemini mcp add --transport http distral 'http://127.0.0.1:3333/mcp'");
    expect(gemini.snippet).toContain('gemini extensions install https://github.com/Distral-Docs/distral-plugin');
    expect(gemini.snippet).not.toContain('Authorization');
    expect(gemini.note).toContain('/mcp auth distral');

    const opencode = setups.find((s) => s.id === 'opencode')!;
    expect(JSON.parse(opencode.snippet)).toEqual({
      $schema: 'https://opencode.ai/config.json',
      mcp: { distral: { type: 'remote', url: 'http://127.0.0.1:3333/mcp', enabled: true } },
    });

    const jetbrains = setups.find((s) => s.id === 'jetbrains')!;
    expect(JSON.parse(jetbrains.snippet)).toEqual({ mcpServers: { distral: { url: 'http://127.0.0.1:3333/mcp' } } });

    const windsurf = setups.find((s) => s.id === 'windsurf')!;
    expect(JSON.parse(windsurf.snippet)).toEqual({
      mcpServers: { distral: { serverUrl: 'http://127.0.0.1:3333/mcp' } },
    });

    const warp = setups.find((s) => s.id === 'warp')!;
    expect(JSON.parse(warp.snippet)).toEqual({ mcpServers: { distral: { url: 'http://127.0.0.1:3333/mcp' } } });

    for (const id of ['claude', 'chatgpt', 'gemini', 'microsoft-copilot', 'perplexity', 'grok', 'meta-ai'] as const) {
      expect(setups.find((s) => s.id === id)!.snippet).toBe('http://127.0.0.1:3333/mcp');
    }

    const deepseek = setups.find((s) => s.id === 'deepseek')!;
    expect(JSON.parse(deepseek.snippet)).toEqual({
      mcpServers: { distral: { type: 'http', url: 'http://127.0.0.1:3333/mcp' } },
    });
  });

  it('adds bearer auth across coding agents and token-capable assistant configs when a token is given', () => {
    const setups = clientSetups(URL_, 'dst_pat_xyz');
    for (const id of [
      'claude-code',
      'cursor',
      'antigravity',
      'vscode',
      'gemini-cli',
      'opencode',
      'jetbrains',
      'windsurf',
      'warp',
      'perplexity',
      'grok',
      'deepseek',
      'meta-ai',
    ] as const) {
      expect(setups.find((s) => s.id === id)!.snippet).toContain('Bearer dst_pat_xyz');
    }

    const codex = setups.find((s) => s.id === 'codex')!;
    expect(codex.snippet).toContain('bearer_token_env_var = "DISTRAL_PAT"');
    expect(codex.snippet).toContain("export DISTRAL_PAT='dst_pat_xyz'");

    const opencode = setups.find((s) => s.id === 'opencode')!;
    expect(JSON.parse(opencode.snippet).mcp.distral.oauth).toBe(false);

    for (const id of ['claude', 'chatgpt', 'gemini', 'microsoft-copilot'] as const) {
      expect(setups.find((s) => s.id === id)!.snippet).toBe(URL_);
    }
  });

  it('quotes URLs safely for the shell', () => {
    const setups = clientSetups("https://x.example/m'cp");
    expect(setups.find((s) => s.id === 'claude-code')!.snippet).toContain(`'https://x.example/m'\\''cp'`);
    expect(setups.find((s) => s.id === 'gemini-cli')!.snippet).toContain(`'https://x.example/m'\\''cp'`);
    expect(setups.find((s) => s.id === 'codex')!.snippet).toContain(`'https://x.example/m'\\''cp'`);
  });

  it('builds GitHub Actions sync snippets across modes, stripping trailing /mcp and quoting tokens safely', () => {
    const comment = githubSyncSnippets('https://cloud.distral.app/w/team/mcp/', {
      mode: 'comment',
      token: "dst_pat_a'b",
    });
    expect(comment.baseUrl).toBe('https://cloud.distral.app/w/team');
    expect(comment.workflowYaml).toContain('types: [closed]');
    expect(comment.workflowYaml).toContain('mode: comment');
    expect(comment.cliCommand).toContain("gh variable set DISTRAL_URL --body 'https://cloud.distral.app/w/team'");
    expect(comment.cliCommand).toContain("gh secret set DISTRAL_TOKEN --body 'dst_pat_a'\\''b'");
    expect(comment.bootstrapPrompt).toContain('code_paths');

    const propose = githubSyncSnippets('https://docs.example.com/mcp', { mode: 'propose' });
    expect(propose.baseUrl).toBe('https://docs.example.com');
    expect(propose.workflowYaml).toContain('mode: propose');
    expect(propose.cliCommand).toContain("'YOUR_DISTRAL_TOKEN'");

    const preview = githubSyncSnippets('https://docs.example.com/mcp', { mode: 'pr-comment' });
    expect(preview.workflowYaml).toContain('types: [opened, synchronize]');
    expect(preview.workflowYaml).toContain('pull-requests: write');
    expect(preview.workflowYaml).toContain('github-token: ${{ secrets.GITHUB_TOKEN }}');
    expect(preview.workflowYaml).toContain('mode: pr-comment');
  });

  it('sets up written updates on push, with the model key asked for and never shown', () => {
    const rewrite = githubSyncSnippets('https://docs.example.com/mcp', { mode: 'rewrite', token: 'dst_pat_abc' });
    expect(rewrite.workflowYaml).toContain('push:\n    branches: [main]');
    expect(rewrite.workflowYaml).not.toContain('pull_request');
    expect(rewrite.workflowYaml).toContain('mode: rewrite');
    expect(rewrite.workflowYaml).toContain('model-api-key: ${{ secrets.DOCS_MODEL_KEY }}');
    expect(rewrite.cliCommand).toMatch(/\ngh variable set DOCS_MODEL && gh secret set DOCS_MODEL_KEY$/);
    expect(githubSyncSnippets('https://docs.example.com/mcp', { mode: 'comment' }).cliCommand).not.toContain('DOCS_MODEL');
  });
});
