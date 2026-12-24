import { describe, expect, it } from 'vitest';
import { parseWorkspaces, summarizeEvents, webhookStatusLine } from '../src/ui/webhooks';

describe('webhook settings text', () => {
  it('parses the workspaces box', () => {
    expect(parseWorkspaces('')).toEqual(['*']);
    expect(parseWorkspaces(' Eng, product ,eng')).toEqual(['eng', 'product']);
    expect(parseWorkspaces('eng, *')).toEqual(['*']);
  });

  it('summarizes the events picked', () => {
    expect(summarizeEvents(['page.created', 'page.updated', 'comment.created'])).toBe('Pages: created, edited · Comments: new comments');
    expect(summarizeEvents(['comment.created', 'comment.resolved'])).toBe('Comments: all');
  });

  it('says how deliveries are going', () => {
    expect(webhookStatusLine({ enabled: true, last_status: null, last_error: null, failures_in_a_row: 0 }).text).toBe('Nothing sent yet');
    expect(webhookStatusLine({ enabled: true, last_status: 'failed', last_error: 'HTTP 500', failures_in_a_row: 2 })).toEqual({
      text: 'Last delivery failed: HTTP 500',
      tone: 'bad',
    });
    expect(webhookStatusLine({ enabled: false, last_status: 'failed', last_error: 'x', failures_in_a_row: 50 }).text).toMatch(/Off after 50/);
  });
});
