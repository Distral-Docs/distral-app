import { useEffect, useState, type FormEvent } from 'react';
import { Check, Copy, Hash, Plus, RotateCcw, Send, Trash2, Webhook } from 'lucide-react';
import { api, ApiError, type WebhookDeliveryInfo, type WebhookInfo, type WebhookKind } from '../api';
import { formatCommentTime } from '../ui/comment-logic';
import { copyText } from '../ui/platform';
import { DEFAULT_WEBHOOK_EVENTS, WEBHOOK_EVENT_GROUPS, parseWorkspaces, summarizeEvents, webhookStatusLine } from '../ui/webhooks';

const inputClass =
  'w-full px-2.5 py-1.5 text-xs rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent)]';
const smallButton =
  'inline-flex items-center gap-1 px-2 py-1 text-2xs font-medium rounded-sm border border-[var(--border-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50';

/**
 * Admin-only: send page, comment and proposal events to a Slack channel or to any HTTPS endpoint.
 * Plain webhooks are signed like calls to extensions; see docs/webhooks.md.
 */
export function WebhooksSection({ open, onNotify }: { open: boolean; onNotify?: (message: string) => void }) {
  const [hooks, setHooks] = useState<WebhookInfo[] | null>(null);
  const [allowPrivate, setAllowPrivate] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState<{ name: string; value: string } | null>(null);
  const [openHook, setOpenHook] = useState<string | null>(null);

  const load = () =>
    api
      .listWebhooks()
      .then((res) => {
        setHooks(res.webhooks);
        setAllowPrivate(res.allow_private_networks);
        setHidden(false);
      })
      .catch((err) => {
        if (err instanceof ApiError && [401, 403, 404].includes(err.status)) setHidden(true);
        else setError(err instanceof Error ? err.message : 'Could not load webhooks.');
      });

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSecret(null);
    void load();
  }, [open]);

  if (hidden || !hooks) return null;

  const replace = (h: WebhookInfo) => setHooks((prev) => prev?.map((x) => (x.id === h.id ? h : x)) ?? null);

  async function toggle(h: WebhookInfo) {
    try {
      replace((await api.updateWebhook(h.id, { enabled: !h.enabled })).webhook);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function remove(h: WebhookInfo) {
    if (!window.confirm(`Delete "${h.name}"? Distral stops sending to it at once.`)) return;
    try {
      await api.deleteWebhook(h.id);
      setHooks((prev) => prev?.filter((x) => x.id !== h.id) ?? null);
      onNotify?.(`Deleted ${h.name}`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function test(h: WebhookInfo) {
    try {
      const { delivery } = await api.testWebhook(h.id);
      onNotify?.(
        delivery.status === 'sent'
          ? `Test sent to ${h.name}`
          : `Test to ${h.name} failed: ${delivery.error ?? `HTTP ${delivery.response_status}`}`,
      );
      void load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function rotate(h: WebhookInfo) {
    if (!window.confirm(`Make a new signing secret for "${h.name}"? The old one stops working at once.`)) return;
    try {
      const res = await api.rotateWebhookSecret(h.id);
      setSecret({ name: h.name, value: res.signing_secret });
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <section aria-labelledby="webhooks-title" className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <h3 id="webhooks-title" className="text-xs font-semibold text-[var(--ink-primary)]">
            Slack and webhooks
          </h3>
          <p className="text-2xs text-[var(--ink-muted)]">
            Post page edits, comments and proposed changes to a Slack channel, or send them, signed, to any HTTPS
            endpoint. Only titles, paths and who acted are sent, never page text.
          </p>
        </div>
        {!adding && (
          <button type="button" onClick={() => setAdding(true)} className={smallButton}>
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Add</span>
          </button>
        )}
      </div>

      {secret && <SecretNotice secret={secret} onDone={() => setSecret(null)} />}

      {adding && (
        <AddWebhookForm
          allowPrivate={allowPrivate}
          onCancel={() => setAdding(false)}
          onCreated={(h, signingSecret) => {
            setHooks((prev) => [...(prev ?? []), h]);
            setAdding(false);
            if (signingSecret) setSecret({ name: h.name, value: signingSecret });
            onNotify?.(`Added ${h.name}`);
          }}
        />
      )}

      {hooks.length === 0 && !adding ? (
        <p className="rounded-lg border border-dashed border-[var(--border-subtle)] px-4 py-5 text-center text-2xs text-[var(--ink-muted)]">
          No channels or webhooks yet.
        </p>
      ) : (
        <ul className="space-y-2">
          {hooks.map((h) => {
            const status = webhookStatusLine(h);
            const Icon = h.kind === 'slack' ? Hash : Webhook;
            return (
              <li key={h.id} className="rounded-lg border border-[var(--border-subtle)] p-3 space-y-2">
                <div className="flex items-start gap-2.5">
                  <Icon className="w-4 h-4 mt-0.5 shrink-0 text-[var(--ink-faint)]" aria-hidden="true" />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-baseline gap-2">
                      <span className="text-xs font-medium text-[var(--ink-primary)] truncate">{h.name}</span>
                      <span className="text-2xs text-[var(--ink-muted)]">{h.kind === 'slack' ? 'Slack' : 'Webhook'}</span>
                    </div>
                    <div className="text-2xs font-mono text-[var(--ink-muted)] truncate">{h.url_hint}</div>
                    <div className="text-2xs text-[var(--ink-secondary)]">
                      {summarizeEvents(h.events)}
                      {!h.workspaces.includes('*') && ` · in ${h.workspaces.join(', ')}`}
                    </div>
                    <div
                      className={`text-2xs ${
                        status.tone === 'bad'
                          ? 'text-[var(--status-red)]'
                          : status.tone === 'ok'
                            ? 'text-[var(--status-green,var(--ink-secondary))]'
                            : 'text-[var(--ink-muted)]'
                      }`}
                    >
                      {status.text}
                      {h.last_delivery_at && ` · ${formatCommentTime(h.last_delivery_at)}`}
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={h.enabled}
                    aria-label={`Send to ${h.name}`}
                    onClick={() => toggle(h)}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition cursor-pointer ${
                      h.enabled ? 'bg-[var(--accent)] border-[var(--accent)]' : 'bg-[var(--bg-subtle)] border-[var(--border-default)]'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${h.enabled ? 'translate-x-4' : 'translate-x-0.5'}`}
                    />
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5 pl-6">
                  <button type="button" onClick={() => test(h)} disabled={!h.enabled} className={smallButton}>
                    <Send className="w-3 h-3" aria-hidden="true" />
                    <span>Send test</span>
                  </button>
                  <button type="button" onClick={() => setOpenHook(openHook === h.id ? null : h.id)} className={smallButton} aria-expanded={openHook === h.id} aria-label={`Deliveries to ${h.name}`}>
                    <span>{openHook === h.id ? 'Hide deliveries' : 'Deliveries'}</span>
                  </button>
                  {h.kind === 'webhook' && (
                    <button type="button" onClick={() => rotate(h)} className={smallButton}>
                      <RotateCcw className="w-3 h-3" aria-hidden="true" />
                      <span>New secret</span>
                    </button>
                  )}
                  <button type="button" onClick={() => remove(h)} className={`${smallButton} text-[var(--status-red)] hover:text-[var(--status-red)]`} aria-label={`Delete ${h.name}`}>
                    <Trash2 className="w-3 h-3" aria-hidden="true" />
                  </button>
                </div>
                {openHook === h.id && <DeliveryList hook={h} />}
              </li>
            );
          })}
        </ul>
      )}

      {error && (
        <div role="alert" className="rounded-sm border border-[var(--status-red-border)] bg-[var(--status-red-bg)] px-3 py-2 text-xs text-[var(--status-red)]">
          {error}
        </div>
      )}
    </section>
  );
}

function SecretNotice({ secret, onDone }: { secret: { name: string; value: string }; onDone: () => void }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <div className="rounded-lg border border-[var(--accent)] bg-[var(--accent-soft)] p-3 space-y-2">
      <p className="text-2xs text-[var(--ink-primary)]">
        Signing secret for <span className="font-medium">{secret.name}</span>. Copy it now: it isn't shown again. Your
        endpoint uses it to check the <span className="font-mono">distral-signature</span> header.
      </p>
      <div className="flex items-center gap-2">
        <code className="flex-1 min-w-0 select-all truncate rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] px-2 py-1 text-2xs">{secret.value}</code>
        <button
          type="button"
          className={smallButton}
          onClick={async () => setCopied(await copyText(secret.value))}
        >
          {copied ? <Check className="w-3 h-3" aria-hidden="true" /> : <Copy className="w-3 h-3" aria-hidden="true" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
        <button type="button" className={smallButton} onClick={onDone}>
          Done
        </button>
      </div>
      {copied === false && <p role="alert">Could not copy. Select the signing secret and copy it manually.</p>}
    </div>
  );
}

function AddWebhookForm({
  allowPrivate,
  onCancel,
  onCreated,
}: {
  allowPrivate: boolean;
  onCancel: () => void;
  onCreated: (h: WebhookInfo, signingSecret?: string) => void;
}) {
  const [kind, setKind] = useState<WebhookKind>('slack');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [workspaces, setWorkspaces] = useState('');
  const [events, setEvents] = useState<string[]>(DEFAULT_WEBHOOK_EVENTS);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await api.createWebhook({ name: name.trim(), kind, url: url.trim(), events, workspaces: parseWorkspaces(workspaces) });
      onCreated(res.webhook, res.signing_secret);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const toggleEvent = (type: string) => setEvents((prev) => (prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type]));

  return (
    <form onSubmit={submit} className="rounded-lg border border-[var(--border-subtle)] p-3 space-y-3" aria-label="Add a channel or webhook">
      <div role="radiogroup" aria-label="Kind" className="flex rounded-md border border-[var(--border-subtle)] p-0.5 w-fit">
        {(['slack', 'webhook'] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={kind === k}
            onClick={() => setKind(k)}
            className={`px-3 py-1 text-2xs rounded cursor-pointer ${
              kind === k ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] font-medium shadow-[var(--shadow-xs)] border border-[var(--border-subtle)]' : 'text-[var(--ink-muted)] border border-transparent'
            }`}
          >
            {k === 'slack' ? 'Slack channel' : 'Webhook'}
          </button>
        ))}
      </div>
      <label className="block space-y-1">
        <span className="text-2xs font-medium text-[var(--ink-secondary)]">Name</span>
        <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === 'slack' ? '#docs-updates' : 'Search indexer'} required maxLength={80} />
      </label>
      <label className="block space-y-1">
        <span className="text-2xs font-medium text-[var(--ink-secondary)]">{kind === 'slack' ? 'Slack webhook link' : 'Endpoint URL'}</span>
        <input
          className={`${inputClass} font-mono`}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder={kind === 'slack' ? 'https://hooks.slack.com/services/…' : 'https://example.com/distral-events'}
          required
          type="url"
        />
        <span className="block text-2xs text-[var(--ink-muted)]">
          {kind === 'slack'
            ? 'In Slack, add the Incoming Webhooks app to the channel and copy its link.'
            : allowPrivate
              ? 'https:// or http://. Addresses on private networks are allowed on this server.'
              : 'Must be https:// on the public internet.'}
        </span>
      </label>
      <fieldset className="space-y-2">
        <legend className="text-2xs font-medium text-[var(--ink-secondary)]">Send when</legend>
        {WEBHOOK_EVENT_GROUPS.map((g) => (
          <div key={g.label} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="w-28 shrink-0 text-2xs text-[var(--ink-muted)]">{g.label}</span>
            {g.events.map((ev) => (
              <label key={ev.type} className="inline-flex items-center gap-1 text-2xs text-[var(--ink-primary)] cursor-pointer">
                <input type="checkbox" checked={events.includes(ev.type)} onChange={() => toggleEvent(ev.type)} />
                {ev.label}
              </label>
            ))}
          </div>
        ))}
      </fieldset>
      <label className="block space-y-1">
        <span className="text-2xs font-medium text-[var(--ink-secondary)]">Workspaces</span>
        <input className={inputClass} value={workspaces} onChange={(e) => setWorkspaces(e.target.value)} placeholder="Every workspace, or a list such as eng, product" />
      </label>
      {error && <p role="alert" className="text-2xs text-[var(--status-red)]">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className={smallButton}>
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving || events.length === 0}
          className="px-3 py-1 text-2xs font-medium rounded-sm bg-[var(--accent)] text-[var(--accent-ink)] cursor-pointer disabled:opacity-50"
        >
          {saving ? 'Adding…' : kind === 'slack' ? 'Add channel' : 'Add webhook'}
        </button>
      </div>
    </form>
  );
}

function DeliveryList({ hook }: { hook: WebhookInfo }) {
  const [items, setItems] = useState<WebhookDeliveryInfo[] | null>(null);
  useEffect(() => {
    api
      .webhookDeliveries(hook.id)
      .then((res) => setItems(res.deliveries))
      .catch(() => setItems([]));
  }, [hook.id]);

  async function redeliver(d: WebhookDeliveryInfo) {
    const res = await api.redeliverWebhook(hook.id, d.id).catch(() => null);
    if (res) setItems((prev) => prev?.map((x) => (x.id === d.id ? res.delivery : x)) ?? null);
  }

  if (!items) return <p className="pl-6 text-2xs text-[var(--ink-muted)]">Loading…</p>;
  if (items.length === 0) return <p className="pl-6 text-2xs text-[var(--ink-muted)]">No deliveries yet.</p>;
  return (
    <ul className="pl-6 space-y-1">
      {items.slice(0, 20).map((d) => (
        <li key={d.id} className="flex items-center gap-2 text-2xs">
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${d.status === 'sent' ? 'bg-[var(--status-green,#2e7d32)]' : d.status === 'failed' ? 'bg-[var(--status-red)]' : 'bg-[var(--ink-faint)]'}`}
            aria-hidden="true"
          />
          <span className="font-mono text-[var(--ink-secondary)]">{d.event_type}</span>
          <span className="text-[var(--ink-muted)] truncate">
            {d.status === 'sent'
              ? `HTTP ${d.response_status}`
              : d.status === 'pending'
                ? `retrying (${d.attempts} tries)`
                : (d.error ?? 'failed')}
          </span>
          <span className="ml-auto shrink-0 text-[var(--ink-muted)] tabular">{formatCommentTime(d.created_at)}</span>
          {d.status !== 'sent' && (
            <button type="button" onClick={() => redeliver(d)} className="shrink-0 text-[var(--accent)] hover:underline cursor-pointer">
              Retry
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
