import { afterEach, describe, expect, it, vi } from 'vitest';
import { DOC_WIDTH_STORAGE_KEY, readInitialDocWidth, saveDocWidth } from '../src/ui/platform';

function makeStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    store,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('doc width preference', () => {
  it('defaults to comfortable when no value is stored or window is absent', () => {
    expect(readInitialDocWidth()).toBe('comfortable');
    const localStorage = makeStorage();
    vi.stubGlobal('window', { localStorage });
    expect(readInitialDocWidth()).toBe('comfortable');
  });

  it('reads persisted wide and comfortable values and ignores invalid entries', () => {
    vi.stubGlobal('window', { localStorage: makeStorage({ [DOC_WIDTH_STORAGE_KEY]: 'wide' }) });
    expect(readInitialDocWidth()).toBe('wide');

    vi.stubGlobal('window', { localStorage: makeStorage({ [DOC_WIDTH_STORAGE_KEY]: 'comfortable' }) });
    expect(readInitialDocWidth()).toBe('comfortable');

    vi.stubGlobal('window', { localStorage: makeStorage({ [DOC_WIDTH_STORAGE_KEY]: 'huge' }) });
    expect(readInitialDocWidth()).toBe('comfortable');
  });

  it('persists updates to localStorage and ignores storage errors', () => {
    const localStorage = makeStorage();
    vi.stubGlobal('window', { localStorage });
    saveDocWidth('wide');
    expect(localStorage.store.get(DOC_WIDTH_STORAGE_KEY)).toBe('wide');
    expect(readInitialDocWidth()).toBe('wide');

    vi.stubGlobal('window', {
      localStorage: {
        getItem: () => {
          throw new Error('blocked');
        },
        setItem: () => {
          throw new Error('blocked');
        },
      },
    });
    expect(readInitialDocWidth()).toBe('comfortable');
    expect(() => saveDocWidth('wide')).not.toThrow();
  });
});
