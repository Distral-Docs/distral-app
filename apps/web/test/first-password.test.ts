import { describe, expect, it } from 'vitest';
import { suggestPassword } from '../src/ui/first-password';

describe('suggested first passwords', () => {
  it('are easy to read out, long enough and never the same', () => {
    const made = Array.from({ length: 200 }, suggestPassword);
    for (const p of made) expect(p).toMatch(/^([a-hjkmnp-z2-9]{4}-){3}[a-hjkmnp-z2-9]{4}$/);
    expect(new Set(made).size).toBe(200);
  });
});
