import { describe, expect, it } from 'vitest';
import { clientSetups } from '../src/ui/connect-clients';
import {
  CLIENT_BRAND_THEMES,
  GIT_PROVIDER_THEMES,
  brandStyle,
  extensionInitials,
  fallbackExtensionTheme,
  matchExtensionBrand,
} from '../src/ui/brand-themes';

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

describe('brand themes', () => {
  it('defines light and dark hex colors for every MCP client', () => {
    const setups = clientSetups('https://example.com/mcp');
    for (const setup of setups) {
      const theme = CLIENT_BRAND_THEMES[setup.id];
      expect(theme, setup.id).toBeDefined();
      expect(theme.color, `${setup.id}.color`).toMatch(HEX_COLOR);
      expect(theme.darkColor, `${setup.id}.darkColor`).toMatch(HEX_COLOR);
    }
  });

  it('defines light and dark hex colors for all Git/CI providers', () => {
    for (const provider of ['github', 'gitlab', 'jenkins'] as const) {
      const theme = GIT_PROVIDER_THEMES[provider];
      expect(theme).toBeDefined();
      expect(theme.color).toMatch(HEX_COLOR);
      expect(theme.darkColor).toMatch(HEX_COLOR);
    }
  });

  it('formats CSS custom properties via brandStyle', () => {
    expect(brandStyle(GIT_PROVIDER_THEMES.gitlab)).toEqual({
      '--brand-color': GIT_PROVIDER_THEMES.gitlab.color,
      '--brand-color-dark': GIT_PROVIDER_THEMES.gitlab.darkColor,
    });
  });

  it('matches known extension brands across id, name, and homepage', () => {
    expect(matchExtensionBrand({ id: 'acme.linear-sync', name: 'Linear Issue Sync' })).toBe('linear');
    expect(matchExtensionBrand({ id: 'acme.openapi-blocks', name: 'OpenAPI Live Blocks' })).toBe('openapi');
    expect(matchExtensionBrand({ id: 'acme.docs', name: 'Spec Viewer', homepage: 'https://swagger.io' })).toBe('openapi');
    expect(matchExtensionBrand({ id: 'org.jira', name: 'Issues' })).toBe('jira');
    expect(matchExtensionBrand({ id: 'org.dd', name: 'Datadog Alerts' })).toBe('datadog');
    expect(matchExtensionBrand({ id: 'org.gl', name: 'MR Mirror', homepage: 'https://gitlab.example.com' })).toBe('gitlab');
    expect(matchExtensionBrand({ id: 'acme.custom-tool', name: 'Custom Helper', homepage: 'https://example.com' })).toBeNull();
  });

  it('produces deterministic non-empty initials and fallback themes', () => {
    expect(extensionInitials('Custom Helper')).toBe('CH');
    expect(extensionInitials('Metrics')).toBe('ME');
    expect(extensionInitials('   ')).toBe('EX');

    const a = fallbackExtensionTheme('acme.custom-tool');
    const b = fallbackExtensionTheme('acme.custom-tool');
    expect(a).toEqual(b);
    expect(a.color).toMatch(HEX_COLOR);
    expect(a.darkColor).toMatch(HEX_COLOR);
  });
});
