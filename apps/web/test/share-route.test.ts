import { describe, expect, it } from 'vitest';
import { shareTokenFromPath, unlinkWikilinks } from '../src/ui/share-route';

describe('share link routes', () => {
  const token = 'dst_share_' + 'a'.repeat(43);

  it('recognises /s/<token>, under a Cloud prefix too', () => {
    expect(shareTokenFromPath(`/s/${token}`, '')).toBe(token);
    expect(shareTokenFromPath(`/s/${token}/`, '')).toBe(token);
    expect(shareTokenFromPath(`/w/acme/s/${token}`, '/w/acme')).toBe(token);
  });

  it('leaves every other address to the app', () => {
    expect(shareTokenFromPath('/', '')).toBeNull();
    expect(shareTokenFromPath('/p/eng/auth', '')).toBeNull();
    expect(shareTokenFromPath(`/s/${token}/content`, '')).toBeNull();
    expect(shareTokenFromPath('/s/', '')).toBeNull();
    expect(shareTokenFromPath('/s/bad%2Ftoken', '')).toBeNull();
    expect(shareTokenFromPath(`/w/other/s/${token}`, '/w/acme')).toBeNull();
  });

  it('shows links to other pages as plain text', () => {
    expect(unlinkWikilinks('See [[eng/auth|the auth page]] and [[ops/runbook]].')).toBe(
      'See the auth page and ops/runbook.',
    );
    expect(unlinkWikilinks('Plain [link](https://example.com) stays.')).toBe('Plain [link](https://example.com) stays.');
  });

  it('handles long unmatched brackets in linear time', () => {
    const started = Date.now();
    unlinkWikilinks('[['.repeat(50_000) + 'x');
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
