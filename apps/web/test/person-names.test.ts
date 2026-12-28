import { describe, expect, it, vi } from 'vitest';
import { PersonNames } from '../src/ui/person-names';

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('names for recorded sign-ins', () => {
  it('asks once for everyone on screen and redraws when the names arrive', async () => {
    const load = vi.fn(async () => ({ 'maya@example.com': 'Maya Okafor' }));
    const names = new PersonNames(load);
    const redraw = vi.fn();
    names.subscribe(redraw);
    expect(names.nameOf('maya@example.com')).toBe('maya@example.com');
    names.nameOf('maya@example.com');
    names.nameOf('Claude Code');
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith(['maya@example.com', 'Claude Code']);
    expect(redraw).toHaveBeenCalledTimes(1);
    expect(names.nameOf('maya@example.com')).toBe('Maya Okafor');
    expect(names.nameOf('Claude Code')).toBe('Claude Code');
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('keeps the sign-in when the lookup fails, and tries again later', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ a: 'Ana' });
    const names = new PersonNames(load);
    names.nameOf('a');
    await settle();
    expect(names.nameOf('a')).toBe('a');
    await settle();
    expect(names.nameOf('a')).toBe('Ana');
  });
});
