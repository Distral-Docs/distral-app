import { describe, expect, it } from 'vitest';
import { digestTimeLabel, emailStatusLine } from '../src/ui/email-settings';

describe('email settings text', () => {
  it('says where email goes, or why it does not', () => {
    expect(emailStatusLine({ email_enabled: false, email: 'a@example.com', transport: 'none' })).toMatch(/off on this server/);
    expect(emailStatusLine({ email_enabled: true, email: null, transport: 'smtp' })).toMatch(/no email address/);
    expect(emailStatusLine({ email_enabled: true, email: 'a@example.com', transport: 'file' })).toMatch(/kept on the server/);
    expect(emailStatusLine({ email_enabled: true, email: 'a@example.com', transport: 'smtp' })).toMatch(/^Emails go to a@example.com/);
  });

  it('shows the digest hour in local time', () => {
    const label = digestTimeLabel(8, new Date('2026-12-23T00:00:00Z'), 'en-US');
    expect(label).toMatch(/\d{1,2}:00/);
  });
});
