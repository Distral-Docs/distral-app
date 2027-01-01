import { describe, expect, it } from 'vitest';
import { EXTENSION_HEADERS, signPayload } from '@distral/extension-sdk';
import { createHandler as createLinearHandler } from '../examples/linear-sync/extension.js';
import { createHandler as createJiraHandler } from '../examples/jira-sync/extension.js';

describe('Official Linear & Jira extensions', () => {
  it('serves sandboxed block HTML and handles signed tool/event calls', async () => {
    const secret = 'ext-secret-123456';
    const seen: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      seen.push(String(input));
      return new Response(
        JSON.stringify({
          data: { issueCreate: { success: true, issue: { identifier: 'ENG-1', url: 'https://linear.app/eng/1' } } },
          key: 'PROJ-1',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const linear = createLinearHandler({ secret, apiKey: 'lin_test', apiUrl: 'https://linear.test/graphql', fetch: mockFetch });
    const linearBlock = await linear(new Request('http://localhost:4010/blocks/issue'));
    expect(linearBlock.status).toBe(200);
    expect(linearBlock.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(await linearBlock.text()).toContain('distral:block:ready');

    const linearEventBody = JSON.stringify({
      api_version: 'distral.extension/v1',
      type: 'page.updated',
      id: 'evt_1',
      occurred_at: '2027-01-01T00:00:00.000Z',
      workspace: 'eng',
      actor: { subject: 'alice', client: 'web', type: 'human' },
      data: { page_path: 'wiki/eng/plan.md', title: 'Plan', markdown: 'Tracks ENG-42.' },
    });
    const linearSig = await signPayload(secret, linearEventBody);
    const linearEvRes = await linear(
      new Request('http://localhost:4010/events/linear', {
        method: 'POST',
        headers: { 'content-type': 'application/json', [EXTENSION_HEADERS.signature]: linearSig },
        body: linearEventBody,
      }),
    );
    expect(linearEvRes.status).toBe(200);
    expect(seen).toContain('https://linear.test/graphql');

    const jira = createJiraHandler({ secret, baseUrl: 'https://jira.test', authHeader: 'Basic test', fetch: mockFetch });
    const jiraBlock = await jira(new Request('http://localhost:4011/blocks/issue'));
    expect(jiraBlock.status).toBe(200);
    expect(await jiraBlock.text()).toContain('Jira Issue');

    const jiraEvBody = JSON.stringify({
      api_version: 'distral.extension/v1',
      type: 'page.verified',
      id: 'evt_2',
      occurred_at: '2027-01-01T00:00:00.000Z',
      workspace: 'eng',
      actor: { subject: 'alice', client: 'web', type: 'human' },
      data: { page_id: 'dst_123', page_path: 'wiki/eng/plan.md', title: 'Plan', markdown: 'See PROJ-7.' },
    });
    const jiraSig = await signPayload(secret, jiraEvBody);
    const jiraEvRes = await jira(
      new Request('http://localhost:4011/events/jira', {
        method: 'POST',
        headers: { 'content-type': 'application/json', [EXTENSION_HEADERS.signature]: jiraSig },
        body: jiraEvBody,
      }),
    );
    expect(jiraEvRes.status).toBe(200);
    expect(seen.some((u) => u.includes('/rest/api/3/issue/PROJ-7/remotelink'))).toBe(true);
  });
});
