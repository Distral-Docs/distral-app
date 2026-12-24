import { describe, expect, it } from 'vitest';
import {
  changeAffectsEditor,
  describePageChange,
  initials,
  othersOnPage,
  paletteFor,
  pathAfterChange,
  presenceSummary,
  type PageChangedMessage,
  type PresenceMember,
} from '../src/live/presence-logic';

const member = (over: Partial<PresenceMember>): PresenceMember => ({
  conn_id: 'c',
  user_key: 'k',
  name: 'Ada Lovelace',
  kind: 'human',
  state: 'viewing',
  color: 0,
  joined_at: '2026-12-23T10:00:00.000Z',
  ...over,
});

const change = (over: Partial<PageChangedMessage> = {}): PageChangedMessage => ({
  page_id: 'p1',
  operation: 'update',
  revision: 'r2',
  at: '2026-12-23T10:00:00.000Z',
  page_paths: ['wiki/eng/auth.md'],
  by: { name: 'Ada Lovelace', user_key: 'k1', kind: 'human', color: 1 },
  by_you: false,
  ...over,
});

describe('othersOnPage', () => {
  it('leaves me out, shows each person once, editors first', () => {
    const others = othersOnPage(
      [
        member({ conn_id: 'me', user_key: 'mine' }),
        member({ conn_id: 'me-2', user_key: 'mine', state: 'editing' }),
        member({ conn_id: 'g1', user_key: 'grace', name: 'Grace', joined_at: '2026-12-23T09:00:00.000Z' }),
        member({ conn_id: 'a1', user_key: 'ada', name: 'Ada', joined_at: '2026-12-23T11:00:00.000Z' }),
        member({ conn_id: 'a2', user_key: 'ada', name: 'Ada', state: 'editing', joined_at: '2026-12-23T11:05:00.000Z' }),
      ],
      'me',
      'mine',
    );
    expect(others.map((m) => `${m.name}:${m.state}`)).toEqual(['Ada:editing', 'Grace:viewing']);
  });
});

describe('presence copy', () => {
  it('summarises who is here', () => {
    expect(presenceSummary([])).toBe('');
    expect(presenceSummary([member({ state: 'editing' })])).toBe('Ada Lovelace is editing');
    expect(presenceSummary([member({}), member({ name: 'Grace' })])).toBe('Ada Lovelace and Grace are here');
    expect(presenceSummary([member({}), member({}), member({})])).toBe('Ada Lovelace and 2 others are here');
  });

  it('makes initials from names and emails', () => {
    expect(initials('Ada Lovelace')).toBe('AL');
    expect(initials('grace.hopper')).toBe('GH');
    expect(initials('admin')).toBe('AD');
    expect(initials('')).toBe('?');
  });

  it('keeps colours inside the palette', () => {
    expect(paletteFor(3)).toEqual(paletteFor(11));
    expect(paletteFor(Number.NaN)).toEqual(paletteFor(0));
  });

  it('describes changes by people, agents and other tabs', () => {
    expect(describePageChange(change())).toBe('Ada Lovelace saved a newer version of this page.');
    expect(describePageChange(change({ by: { name: 'Claude', user_key: 'x', kind: 'agent', color: 0, via: 'claude-code' } }))).toBe(
      'Claude (via claude-code) saved a newer version of this page.',
    );
    expect(describePageChange(change({ by_you: true }))).toBe('You saved a newer version of this page in another tab.');
    expect(describePageChange(change({ operation: 'delete' }))).toBe('Ada Lovelace moved this page to the trash.');
  });
});

describe('changeAffectsEditor', () => {
  it('ignores our own in-flight save and the revision we started from', () => {
    expect(changeAffectsEditor(null, 'r1', false)).toBe(false);
    expect(changeAffectsEditor(change({ revision: 'r1' }), 'r1', false)).toBe(false);
    expect(changeAffectsEditor(change({ by_you: true }), 'r1', true)).toBe(false);
    expect(changeAffectsEditor(change({ by_you: true }), 'r1', false)).toBe(true);
    expect(changeAffectsEditor(change(), 'r1', true)).toBe(true);
  });
});

describe('pathAfterChange', () => {
  it('follows a move', () => {
    expect(pathAfterChange(change({ operation: 'move', page_paths: ['wiki/eng/auth.md', 'wiki/eng/login.md'] }), 'wiki/eng/auth.md')).toBe(
      'wiki/eng/login.md',
    );
    expect(pathAfterChange(change(), 'wiki/eng/auth.md')).toBe('wiki/eng/auth.md');
  });
});
