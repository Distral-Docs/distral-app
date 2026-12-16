/**
 * Presets for OAuth clients an admin creates by hand. Most clients (Claude, ChatGPT, Cursor, VS Code)
 * register themselves, so these are only for connectors that ask for a client ID and secret.
 */
export interface OAuthClientPreset {
  id: 'gemini-enterprise' | 'custom';
  label: string;
  clientName: string;
  redirectUris: string[];
  note: string;
}

export const GEMINI_ENTERPRISE_REDIRECT = 'https://vertexaisearch.cloud.google.com/oauth-redirect';

export const OAUTH_CLIENT_PRESETS: OAuthClientPreset[] = [
  {
    id: 'gemini-enterprise',
    label: 'Gemini Enterprise',
    clientName: 'Gemini Enterprise',
    redirectUris: [GEMINI_ENTERPRISE_REDIRECT],
    note: 'Paste these values into Gemini Enterprise when you add Distral as a custom MCP server, and turn PKCE on.',
  },
  {
    id: 'custom',
    label: 'Other',
    clientName: '',
    redirectUris: [],
    note: 'For any other client that asks for a client ID and secret. Use the redirect URI that client gives you.',
  },
];

/** Splits a textarea of redirect URIs (one per line or comma separated) into a clean list. */
export function parseRedirectUris(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}
