import { describe, expect, it } from 'vitest';
import {
  GEMINI_ENTERPRISE_REDIRECT,
  OAUTH_CLIENT_PRESETS,
  parseRedirectUris,
} from '../src/ui/oauth-client-presets';

describe('OAuth client presets', () => {
  it('pre-fills the Gemini Enterprise redirect URI', () => {
    const gemini = OAUTH_CLIENT_PRESETS.find((p) => p.id === 'gemini-enterprise')!;
    expect(gemini.redirectUris).toEqual([GEMINI_ENTERPRISE_REDIRECT]);
    expect(GEMINI_ENTERPRISE_REDIRECT).toBe('https://vertexaisearch.cloud.google.com/oauth-redirect');
  });

  it('splits redirect URIs on lines, spaces and commas, and drops duplicates', () => {
    expect(parseRedirectUris(' https://a.example/cb\n\nhttps://b.example/cb, https://a.example/cb ')).toEqual([
      'https://a.example/cb',
      'https://b.example/cb',
    ]);
    expect(parseRedirectUris('   ')).toEqual([]);
  });
});
