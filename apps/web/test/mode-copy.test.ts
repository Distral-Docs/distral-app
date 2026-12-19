import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_REVIEW_INTERVAL_DAYS, evaluatePageFreshness } from '@distral/shared';
import {
  defaultDeveloperMode,
  developerModeKey,
  isCloudWorkspace,
  loadDeveloperMode,
  modeCopy,
  saveDeveloperMode,
} from '../src/ui/mode-copy';
import { describeFreshness } from '../src/ui/freshness';
import { DeveloperModeContext } from '../src/components/DeveloperMode';
import { PageEditor } from '../src/components/PageEditor';
import { Sidebar } from '../src/components/Sidebar';

function memoryStore() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    map,
  };
}

describe('default mode', () => {
  it('starts Cloud workspaces in Simple mode and self-hosted servers in Developer mode', () => {
    expect(isCloudWorkspace('/w/acme')).toBe(true);
    expect(isCloudWorkspace('/w/acme/sub')).toBe(true);
    expect(isCloudWorkspace('')).toBe(false);
    expect(isCloudWorkspace('/docs')).toBe(false);
    expect(isCloudWorkspace('/wiki')).toBe(false);
    expect(defaultDeveloperMode('/w/acme')).toBe(false);
    expect(defaultDeveloperMode('')).toBe(true);
    expect(defaultDeveloperMode('/internal/docs')).toBe(true);
  });

  it('remembers each person’s choice per workspace', () => {
    const store = memoryStore();
    expect(loadDeveloperMode('alice', '/w/acme', store)).toBe(false);
    saveDeveloperMode('alice', true, '/w/acme', store);
    expect(loadDeveloperMode('alice', '/w/acme', store)).toBe(true);
    // Another person on the same browser, and the same person in another workspace, keep the default.
    expect(loadDeveloperMode('bob', '/w/acme', store)).toBe(false);
    expect(loadDeveloperMode('alice', '/w/other', store)).toBe(false);
    saveDeveloperMode('carol', false, '', store);
    expect(loadDeveloperMode('carol', '', store)).toBe(false);
    expect(loadDeveloperMode('dave', '', store)).toBe(true);
  });

  it('namespaces the storage key with the workspace prefix', () => {
    expect(developerModeKey('alice', '/w/acme')).toBe('/w/acme:distral:developer-mode:alice');
    expect(developerModeKey('alice', '')).toBe('distral:developer-mode:alice');
  });

  it('falls back to the default when storage is missing or broken', () => {
    expect(loadDeveloperMode('alice', '/w/acme', null)).toBe(false);
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(loadDeveloperMode('alice', '', broken)).toBe(true);
    expect(() => saveDeveloperMode('alice', true, '', broken)).not.toThrow();
    const odd = memoryStore();
    odd.map.set(developerModeKey('alice', ''), 'maybe');
    expect(loadDeveloperMode('alice', '', odd)).toBe(true);
  });
});

describe('copy map', () => {
  const simple = modeCopy(false);
  const dev = modeCopy(true);

  it('names versions instead of commit SHAs in Simple mode', () => {
    const sha = 'a1b2c3d4e5f6a7b8c9d0';
    expect(simple.historyButton).toBe('Version history');
    expect(simple.revisionChip(sha)).toBe('Version history');
    expect(simple.revisionTitle(sha, 'Fix typo', 'Dec 1')).toBe('Fix typo (Dec 1)');
    expect(simple.revisionTitle(sha, 'Fix typo', 'Dec 1')).not.toContain('a1b2c3d');
    expect(dev.revisionChip(sha)).toBe('rev a1b2c3d');
    expect(dev.revisionTitle(sha, 'Fix typo', 'Dec 1')).toBe('a1b2c3d · Fix typo (Dec 1)');
  });

  it('says Needs review for proposals in Simple mode', () => {
    expect(simple.filterPending(3)).toBe('Needs review (3)');
    expect(simple.pendingHeading(3)).toBe('Needs review (3)');
    expect(dev.filterPending(3)).toBe('Pending (3)');
    expect(dev.pendingHeading(3)).toBe('Pending proposals (3)');
  });

  it('says Lock section in Simple mode and names the marker in Developer mode', () => {
    expect(simple.lockLabel).toBe('Lock section');
    expect(simple.lockPill).not.toContain('human:lock');
    expect(dev.lockDescription).toContain('<!-- human:lock -->');
  });

  it('says Connect AI in Simple mode and MCP in Developer mode', () => {
    expect(simple.connectAiLabel).toBe('Connect AI');
    expect(`${simple.connectAiLabel} ${simple.connectAiSubtitle} ${simple.endpointLabel}`).not.toMatch(/MCP|OAuth|token/i);
    expect(dev.connectAiLabel).toBe('MCP & API Keys');
    expect(dev.endpointLabel).toContain('MCP');
  });

  it('words review dates without SLA jargon in Simple mode', () => {
    const summary = { verified: 4, active: 1, due_soon: 2, stale: 1 };
    expect(simple.freshnessChips(summary)).toEqual(['4 verified', '1 page not yet verified', '3 need review']);
    expect(simple.freshnessHeading(60)).not.toMatch(/SLA/);
    expect(dev.freshnessChips(summary)).toEqual(['4 verified', '1 unverified active', '2 due soon · 1 stale']);
  });
});

describe('freshness wording', () => {
  const now = new Date('2026-12-15T12:00:00Z');
  const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();
  const stamp = (fm: Parameters<typeof evaluatePageFreshness>[0], wording: 'simple' | 'developer') =>
    describeFreshness(fm, evaluatePageFreshness(fm, DEFAULT_REVIEW_INTERVAL_DAYS, now), now, wording);
  const base = { status: 'active', updated_at: daysAgo(100), review_interval_days: 60 };

  it('says Verified or Needs review in Simple mode', () => {
    expect(stamp({ ...base, verified_at: daysAgo(5), verified_by: 'alice' }, 'simple').label).toBe('Verified');
    expect(stamp({ ...base, verified_at: daysAgo(57) }, 'simple').label).toBe('Needs review');
    const expired = stamp({ ...base, verified_at: daysAgo(70) }, 'simple');
    expect(expired.label).toBe('Needs review');
    expect(expired.detail).not.toMatch(/SLA/);
    expect(stamp({ status: 'active', updated_at: daysAgo(400) }, 'simple').label).toBe('Needs review');
  });

  it('keeps the precise states in Developer mode', () => {
    expect(stamp({ ...base, verified_at: daysAgo(5) }, 'developer').label).toBe('Verified · valid 55d');
    expect(stamp({ ...base, verified_at: daysAgo(70) }, 'developer').label).toBe('Stale · 10d overdue');
  });

  it('leaves draft, archived and fresh active pages as they are', () => {
    expect(stamp({ status: 'draft', updated_at: daysAgo(1) }, 'simple').label).toBe('Draft');
    expect(stamp({ status: 'active', updated_at: daysAgo(1) }, 'simple').label).toBe('Active');
  });
});

describe('the editor in each mode', () => {
  const render = (developerMode: boolean) =>
    renderToStaticMarkup(
      createElement(
        DeveloperModeContext.Provider,
        { value: developerMode },
        createElement(PageEditor, {
          mode: 'create',
          initialPathPrefix: 'wiki/lantern/',
          onSaved: () => {},
          onCancel: () => {},
        }),
      ),
    );

  it('keeps Simple mode to the title, the canvas and Save, with details closed', () => {
    const html = render(false);
    expect(html).toContain('Untitled document');
    expect(html).toContain('Create page');
    expect(html).not.toContain('aria-label="Editor layout"');
    expect(html).not.toContain('Git path');
    expect(html).not.toContain('Optional commit note');
    expect(html).not.toContain('inspector-sla');
    expect(html).not.toContain('aria-label="Document details"');
  });

  it('shows the Git path, SLA, commit note and view switcher in Developer mode', () => {
    const html = render(true);
    expect(html).toContain('aria-label="Editor layout"');
    expect(html).toContain('Git path');
    expect(html).toContain('Optional commit note');
    expect(html).toContain('inspector-sla');
    expect(html).toContain('aria-label="Document details"');
  });
});

describe('the Developer mode switch', () => {
  const render = (developerMode: boolean) =>
    renderToStaticMarkup(
      createElement(Sidebar, {
        tree: [],
        onGoHome: () => {},
        activePath: null,
        pendingCount: 0,
        staleCount: 0,
        view: 'reader',
        theme: 'light',
        openMobile: false,
        onCloseMobile: () => {},
        onSelectPage: () => {},
        onOpenSearch: () => {},
        onOpenActivity: () => {},
        onOpenImport: () => {},
        onOpenGraph: () => {},
        onOpenNewPage: () => {},
        onOpenNewPageInSpace: () => {},
        onExportSpace: () => {},
        onOpenTokens: () => {},
        onToggleTheme: () => {},
        developerMode,
        onToggleDeveloperMode: () => {},
        onLogout: () => {},
        subject: 'alice',
      } as Parameters<typeof Sidebar>[0]),
    );

  it('shows its state and the matching AI connection label', () => {
    const simple = render(false);
    expect(simple).toContain('role="switch" aria-checked="false"');
    expect(simple).toContain('Connect AI');
    const dev = render(true);
    expect(dev).toContain('role="switch" aria-checked="true"');
    expect(dev).toContain('MCP &amp; API Keys');
  });
});
