import { randomBytes } from 'node:crypto';
import type { WebhookDelivery, Webhook, WebhookKind, WebhookStore } from '@distral/core';
import { EXTENSION_EVENT_TYPES, type ExtensionEvent, type ExtensionEventType } from '@distral/shared';
import type { AuthStore } from '../auth/store.js';
import { logger } from '../observability/logger.js';
import { createNameResolver } from '../web/people.js';
import type { EventSource } from '../events/source.js';
import { slackMessage, webhookHeaders, isSlackWebhookUrl } from './format.js';
import { safePost, checkWebhookUrl, WebhookUrlError } from './safe-post.js';
import { SecretBox } from './secret-box.js';

const TICK_MS = 5_000;
/** Waits before each retry; a delivery gives up after the last. About a day in all. */
export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000, 6 * 3600_000, 15 * 3600_000];

export interface WebhookView {
  id: string;
  name: string;
  kind: WebhookKind;
  url_hint: string;
  events: string[];
  workspaces: string[];
  enabled: boolean;
  created_by: string;
  created_at: string;
  last_status: string | null;
  last_error: string | null;
  last_delivery_at: string | null;
  failures_in_a_row: number;
}

export function webhookView(h: Webhook): WebhookView {
  const { url_enc: _u, secret_enc: _s, updated_at: _a, ...rest } = h;
  return rest;
}

/** `hooks.slack.com/…/abc1` style: enough to tell URLs apart, not enough to use one. */
export function urlHint(raw: string): string {
  const u = new URL(raw);
  const tail = u.pathname.length > 1 ? u.pathname.slice(-4) : '';
  return `${u.host}${u.pathname.length > 1 ? `/…${tail}` : ''}`;
}

export class WebhookDispatcher {
  private timer: NodeJS.Timeout | null = null;
  private inflight: Promise<number> | null = null;
  private readonly box: SecretBox;
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly deps: {
      store: WebhookStore;
      events: EventSource;
      authStore: AuthStore;
      baseUrl: string;
      secret: string;
      allowPrivate: boolean;
      /** WEBHOOKS_PAUSED: nothing is queued or sent. */
      paused?: boolean;
      now?: () => Date;
      /** Replaces the HTTP POST, for tests. */
      post?: typeof safePost;
    },
  ) {
    this.box = new SecretBox(deps.secret);
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  start(): void {
    this.unsubscribe = this.deps.events.subscribe((e) => this.enqueue(e));
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Queues an event for every switched-on webhook that wants it. */
  enqueue(event: ExtensionEvent): number {
    let queued = 0;
    for (const hook of this.deps.store.list()) {
      if (!hook.enabled || !hook.events.includes(event.type)) continue;
      if (!hook.workspaces.includes('*') && !hook.workspaces.includes(event.workspace)) continue;
      if (this.deps.store.enqueue(hook.id, event, JSON.stringify(event), this.now())) queued += 1;
    }
    if (queued > 0) queueMicrotask(() => void this.tick());
    return queued;
  }

  /** Checks a URL for a webhook of this kind. Throws WebhookUrlError with a readable reason. */
  checkUrl(kind: WebhookKind, url: string): void {
    if (kind === 'slack') {
      if (!isSlackWebhookUrl(url)) throw new WebhookUrlError('A Slack link looks like https://hooks.slack.com/services/…');
      return;
    }
    checkWebhookUrl(url, this.deps.allowPrivate);
  }

  /** Creates a webhook. Returns it and, for plain webhooks, the signing secret (shown once). */
  create(input: { name: string; kind: WebhookKind; url: string; events: ExtensionEventType[]; workspaces: string[]; createdBy: string }) {
    this.checkUrl(input.kind, input.url);
    const signingSecret = input.kind === 'webhook' ? `whsec_${randomBytes(24).toString('base64url')}` : null;
    // The id is part of the encryption context, so seal after it exists.
    const hook = this.deps.store.create({
      name: input.name,
      kind: input.kind,
      url_enc: 'pending',
      url_hint: urlHint(input.url),
      secret_enc: null,
      events: input.events,
      workspaces: input.workspaces,
      created_by: input.createdBy,
    });
    const sealed = this.deps.store.update(hook.id, {
      url_enc: this.box.encrypt(input.url, `${hook.id}:url`),
      secret_enc: signingSecret ? this.box.encrypt(signingSecret, `${hook.id}:secret`) : null,
    })!;
    return { webhook: sealed, signingSecret };
  }

  update(id: string, patch: { name?: string; url?: string; events?: ExtensionEventType[]; workspaces?: string[]; enabled?: boolean }) {
    const hook = this.deps.store.get(id);
    if (!hook) return null;
    const next: Parameters<WebhookStore['update']>[1] = {};
    if (patch.name !== undefined) next.name = patch.name;
    if (patch.events !== undefined) next.events = patch.events;
    if (patch.workspaces !== undefined) next.workspaces = patch.workspaces;
    if (patch.enabled !== undefined) next.enabled = patch.enabled;
    if (patch.url !== undefined) {
      this.checkUrl(hook.kind, patch.url);
      next.url_enc = this.box.encrypt(patch.url, `${id}:url`);
      next.url_hint = urlHint(patch.url);
    }
    return this.deps.store.update(id, next);
  }

  /** A new signing secret; the old one stops working at once. */
  rotateSecret(id: string): string | null {
    const hook = this.deps.store.get(id);
    if (!hook || hook.kind !== 'webhook') return null;
    const secret = `whsec_${randomBytes(24).toString('base64url')}`;
    this.deps.store.update(id, { secret_enc: this.box.encrypt(secret, `${id}:secret`) });
    return secret;
  }

  /** Queues a `ping`-style test event (a page.updated about no real page) and sends it now. */
  async sendTest(id: string, actor: { subject: string }): Promise<WebhookDelivery | null> {
    const hook = this.deps.store.get(id);
    if (!hook) return null;
    if (this.deps.paused) throw new WebhookUrlError('Webhooks are paused on this server (WEBHOOKS_PAUSED=true)');
    const event: ExtensionEvent = {
      api_version: 'distral.extension/v1',
      id: `evt_test_${randomBytes(8).toString('hex')}`,
      type: hook.events.find((e): e is ExtensionEventType => (EXTENSION_EVENT_TYPES as readonly string[]).includes(e)) ?? 'page.updated',
      occurred_at: this.now().toISOString(),
      workspace: hook.workspaces.find((w) => w !== '*') ?? 'default',
      actor: { subject: actor.subject, client: 'distral-web-ui', type: 'human' },
      data: { page_path: 'wiki/default/test-from-distral.md', title: 'Test from Distral', summary: 'This is a test delivery. Nothing changed.' },
    };
    this.deps.store.enqueue(hook.id, event, JSON.stringify(event), this.now());
    const delivery = this.deps.store.deliveries(hook.id, 1)[0]!;
    await this.deliver(delivery, hook, true);
    return this.deps.store.getDelivery(delivery.id);
  }

  /** Sends everything due. Returns how many deliveries succeeded. Waits for a run already going. */
  async tick(): Promise<number> {
    if (this.deps.paused) return 0;
    while (this.inflight) await this.inflight.catch(() => 0);
    this.inflight = this.runOnce();
    try {
      return await this.inflight;
    } finally {
      this.inflight = null;
    }
  }

  private async runOnce(): Promise<number> {
    let ok = 0;
    const due = this.deps.store.due(this.now());
    for (const delivery of due) {
      const hook = this.deps.store.get(delivery.webhook_id);
      if (!hook || !hook.enabled) {
        this.deps.store.markFailed(delivery, 'webhook removed or switched off', null, null);
        continue;
      }
      if (await this.deliver(delivery, hook, false)) ok += 1;
    }
    this.deps.store.prune();
    return ok;
  }

  private async deliver(delivery: WebhookDelivery, hook: Webhook, test: boolean): Promise<boolean> {
    const event = JSON.parse(delivery.payload) as ExtensionEvent;
    let url: string;
    let body: string;
    let headers: Record<string, string>;
    try {
      url = this.box.decrypt(hook.url_enc, `${hook.id}:url`);
      if (hook.kind === 'slack') {
        const actorName = createNameResolver(this.deps.authStore).userName(event.actor.subject);
        body = JSON.stringify(slackMessage(event, { baseUrl: this.deps.baseUrl, actorName }));
        headers = {};
      } else {
        const secret = this.box.decrypt(hook.secret_enc!, `${hook.id}:secret`);
        body = delivery.payload;
        headers = webhookHeaders(secret, event, delivery.id, body, this.now());
      }
    } catch (err) {
      // Most likely JWT_SECRET changed: the stored URL can't be read any more.
      this.deps.store.markFailed(delivery, `could not read the stored URL or secret (${(err as Error).message}); enter the URL again`, null, null);
      return false;
    }
    try {
      const res = await (this.deps.post ?? safePost)(url, body, headers, { allowPrivate: this.deps.allowPrivate });
      if (res.status >= 200 && res.status < 300) {
        this.deps.store.markSent(delivery, res.status);
        return true;
      }
      // 4xx other than 408/429 won't fix itself by waiting.
      const permanent = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
      this.fail(delivery, hook, `HTTP ${res.status}${res.body ? `: ${res.body.slice(0, 200)}` : ''}`, res.status, permanent || test);
    } catch (err) {
      const permanent = err instanceof WebhookUrlError;
      this.fail(delivery, hook, (err as Error).message, null, permanent || test);
    }
    return false;
  }

  private fail(delivery: WebhookDelivery, hook: Webhook, error: string, status: number | null, final: boolean) {
    const delay = RETRY_DELAYS_MS[delivery.attempts];
    const retryAt = final || delay === undefined ? null : new Date(this.now().getTime() + delay);
    const switchedOff = this.deps.store.markFailed(delivery, error, status, retryAt);
    logger.warn('webhook delivery failed', { webhook: hook.id, kind: hook.kind, attempts: delivery.attempts + 1, error });
    if (switchedOff) logger.warn('webhook switched off after repeated failures', { webhook: hook.id });
  }
}
