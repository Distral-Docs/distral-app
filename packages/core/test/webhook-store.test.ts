import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { WEBHOOK_DISABLE_AFTER_FAILURES, WebhookStore } from '@distral/core';

const store = () => {
  const s = new WebhookStore(new DatabaseSync(':memory:'));
  s.init();
  return s;
};
const hook = (s: WebhookStore) =>
  s.create({ name: 'h', kind: 'webhook', url_enc: 'v1.x', url_hint: 'example.com', secret_enc: 'v1.y', events: ['page.created'], workspaces: ['*'], created_by: 'admin' });

describe('WebhookStore', () => {
  it('queues an event once per webhook and hands back what is due', () => {
    const s = store();
    const h = hook(s);
    const t = new Date('2026-12-24T00:00:00Z');
    expect(s.enqueue(h.id, { id: 'e1', type: 'page.created' }, '{}', t)).toBe(true);
    expect(s.enqueue(h.id, { id: 'e1', type: 'page.created' }, '{}', t)).toBe(false);
    expect(s.due(t)).toHaveLength(1);
    s.markSent(s.due(t)[0]!, 204);
    expect(s.due(t)).toHaveLength(0);
    expect(s.get(h.id)).toMatchObject({ last_status: 'sent', failures_in_a_row: 0 });
  });

  it('switches a webhook off after too many failures in a row, failing what was waiting', () => {
    const s = store();
    const h = hook(s);
    const t = new Date('2026-12-24T00:00:00Z');
    for (let i = 0; i < WEBHOOK_DISABLE_AFTER_FAILURES; i++) s.enqueue(h.id, { id: `e${i}`, type: 'page.created' }, '{}', t);
    let switchedOff = false;
    for (const d of s.due(t, 1000)) switchedOff = s.markFailed(d, 'HTTP 500', 500, new Date(t.getTime() + 60_000)) || switchedOff;
    expect(switchedOff).toBe(true);
    expect(s.get(h.id)!.enabled).toBe(false);
    expect(s.due(new Date(t.getTime() + 3600_000))).toHaveLength(0);
    // Switching it back on starts the count again.
    expect(s.update(h.id, { enabled: true })!.failures_in_a_row).toBe(0);
  });

  it('keeps only the newest finished deliveries', () => {
    const s = store();
    const h = hook(s);
    for (let i = 0; i < 5; i++) {
      s.enqueue(h.id, { id: `e${i}`, type: 'page.created' }, '{}', new Date(Date.UTC(2026, 11, 24, 0, i)));
      s.markSent(s.deliveries(h.id, 1)[0]!, 200);
    }
    s.prune(30, 3);
    expect(s.deliveries(h.id).map((d) => d.event_id)).toEqual(['e4', 'e3', 'e2']);
    expect(s.remove(h.id)).toBe(true);
    expect(s.deliveries(h.id)).toHaveLength(0);
  });
});
