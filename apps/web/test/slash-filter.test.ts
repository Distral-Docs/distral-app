import { describe, expect, it } from 'vitest';
import { filterSlashOptions } from '../src/ui/slash-filter';
import { SLASH_OPTIONS } from '../src/ui/slash-options';

const first = (typed: string) => filterSlashOptions(SLASH_OPTIONS, typed)[0]?.id;

describe('the "/" menu', () => {
  it('shows every block until something is typed', () => {
    expect(filterSlashOptions(SLASH_OPTIONS, '')).toEqual(SLASH_OPTIONS);
    expect(filterSlashOptions(SLASH_OPTIONS, '  ')).toEqual(SLASH_OPTIONS);
  });

  it('gives each option its own id', () => {
    const ids = SLASH_OPTIONS.map((o) => o.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('puts the block that was asked for first', () => {
    expect(first('lock')).toBe('human_lock');
    expect(first('numbered')).toBe('list-ordered');
    expect(first('ol')).toBe('list-ordered');
    expect(first('bullet')).toBe('list');
    expect(first('h1')).toBe('heading-1');
    expect(first('h2')).toBe('heading-2');
    expect(first('h3')).toBe('heading-3');
    expect(first('heading3')).toBe('heading-3');
    expect(first('head')).toBe('heading-2');
    expect(first('heading')).toBe('heading-2');
    expect(first('quote')).toBe('blockquote');
    expect(first('todo')).toBe('checklist');
    expect(first('table')).toBe('table');
    expect(first('div')).toBe('divider');
    expect(first('code')).toBe('code');
    expect(first('IMG')).toBe('image');
    expect(first('text')).toBe('paragraph');
  });

  it('finds words of a description by how they start, not from their middle', () => {
    expect(first('flowchart')).toBe('mermaid');
    expect(filterSlashOptions(SLASH_OPTIONS, 'lock').map((o) => o.id)).toEqual(['human_lock']);
    expect(filterSlashOptions(SLASH_OPTIONS, 'zzz')).toEqual([]);
  });
});
