import { describe, expect, it } from 'vitest';
import { clientSetups, cursorInstallUrl } from '../src/ui/connect-clients';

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

  it('gives Claude Code, Cursor, VS Code, Gemini CLI and chatbot setups for any URL', () => {
    const setups = clientSetups('http://127.0.0.1:3333/mcp');
    expect(setups.map((s) => s.id)).toEqual(['claude-code', 'cursor', 'vscode', 'gemini-cli', 'chatbots']);
    const claude = setups.find((s) => s.id === 'claude-code')!;
    expect(claude.snippet).toContain("claude mcp add --transport http distral 'http://127.0.0.1:3333/mcp'");
    expect(claude.snippet).not.toContain('Authorization');
    expect(claude.snippet).toContain('/plugin install distral-docs@distral');
    const cursor = setups.find((s) => s.id === 'cursor')!;
    expect(JSON.parse(cursor.snippet)).toEqual({ mcpServers: { distral: { url: 'http://127.0.0.1:3333/mcp' } } });
    const vscode = setups.find((s) => s.id === 'vscode')!;
    const json = vscode.snippet.replace(/^code --add-mcp '/, '').replace(/'$/, '');
    expect(JSON.parse(json)).toEqual({ name: 'distral', type: 'http', url: 'http://127.0.0.1:3333/mcp' });
    const gemini = setups.find((s) => s.id === 'gemini-cli')!;
    expect(gemini.snippet).toContain("gemini mcp add --transport http distral 'http://127.0.0.1:3333/mcp'");
    expect(gemini.snippet).toContain('gemini extensions install https://github.com/Distral-Docs/distral-plugin');
    expect(gemini.snippet).not.toContain('Authorization');
    expect(gemini.note).toContain('/mcp auth distral');
  });

  it('adds the bearer header everywhere when a token is given', () => {
    const setups = clientSetups(URL_, 'dst_pat_xyz');
    for (const id of ['claude-code', 'cursor', 'vscode', 'gemini-cli'] as const) {
      expect(setups.find((s) => s.id === id)!.snippet).toContain('Bearer dst_pat_xyz');
    }
    expect(setups.find((s) => s.id === 'chatbots')!.snippet).toBe(URL_);
  });

  it('quotes URLs safely for the shell', () => {
    const claude = clientSetups("https://x.example/m'cp").find((s) => s.id === 'claude-code')!;
    expect(claude.snippet).toContain(`'https://x.example/m'\\''cp'`);
    const gemini = clientSetups("https://x.example/m'cp").find((s) => s.id === 'gemini-cli')!;
    expect(gemini.snippet).toContain(`'https://x.example/m'\\''cp'`);
  });
});
