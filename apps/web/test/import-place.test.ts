import { describe, expect, it } from 'vitest';
import { placeOf } from '../src/components/ExportImport';

describe('where an imported page goes', () => {
  it('names the space and the pages above it, not a file path', () => {
    expect(placeOf('wiki/default/team-home/onboarding.md')).toBe('Default / Team Home');
    expect(placeOf('wiki/default/notes.md')).toBe('Default');
  });
});
