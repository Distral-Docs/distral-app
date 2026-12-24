import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api, type ExtensionDeliveries as Deliveries } from '../api';
import { summarizeDeliveries } from '../ui/extension-logic';

const STATUS_LABEL: Record<string, string> = {
  delivered: 'Delivered',
  failed: 'Failed',
  pending: 'Waiting to retry',
  skipped: 'Skipped',
};

const STATUS_CLASS: Record<string, string> = {
  delivered: 'text-[var(--status-green)]',
  failed: 'text-[var(--status-red)]',
  pending: 'text-[var(--status-amber)]',
  skipped: 'text-[var(--ink-muted)]',
};

function when(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Recent event deliveries to one extension, with a retry for failed ones. */
export function ExtensionDeliveries({ extensionId, onError }: { extensionId: string; onError: (message: string) => void }) {
  const [data, setData] = useState<Deliveries | null>(null);
  const [open, setOpen] = useState(false);

  async function load() {
    try {
      setData(await api.listExtensionDeliveries(extensionId));
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not load deliveries.');
    }
  }

  useEffect(() => {
    load();
  }, [extensionId]);

  if (!data) return null;
  const summary = summarizeDeliveries(data.counts);
  return (
    <details
      open={open}
      onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
      className="rounded-sm border border-[var(--border-subtle)]"
    >
      <summary className="cursor-pointer px-2.5 py-1.5 text-2xs text-[var(--ink-secondary)]">
        Events sent: {summary || 'none yet'}
        {data.counts.failed > 0 && <span className="ml-1 text-[var(--status-red)]">· needs a look</span>}
      </summary>
      {data.deliveries.length > 0 && (
        <table className="w-full text-2xs border-t border-[var(--border-subtle)]">
          <thead>
            <tr className="text-left text-[var(--ink-muted)]">
              <th className="px-2.5 py-1 font-medium">Event</th>
              <th className="px-2.5 py-1 font-medium">Handler</th>
              <th className="px-2.5 py-1 font-medium">When</th>
              <th className="px-2.5 py-1 font-medium">Result</th>
              <th className="px-2.5 py-1" />
            </tr>
          </thead>
          <tbody>
            {data.deliveries.map((d) => (
              <tr key={d.id} className="border-t border-[var(--border-subtle)] align-top">
                <td className="px-2.5 py-1 font-mono">{d.event_type}</td>
                <td className="px-2.5 py-1">{d.handler}</td>
                <td className="px-2.5 py-1 whitespace-nowrap">{when(d.delivered_at ?? d.created_at)}</td>
                <td className="px-2.5 py-1">
                  <span className={STATUS_CLASS[d.status]}>{STATUS_LABEL[d.status]}</span>
                  {d.attempts > 1 && <span className="text-[var(--ink-muted)]"> after {d.attempts} tries</span>}
                  {d.last_error && d.status !== 'delivered' && (
                    <div className="text-[var(--ink-muted)] break-words">{d.last_error}</div>
                  )}
                </td>
                <td className="px-2.5 py-1 text-right">
                  {(d.status === 'failed' || d.status === 'skipped') && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await api.retryExtensionDelivery(d.id);
                        } catch (err) {
                          onError(err instanceof Error ? err.message : 'Could not send it again.');
                        }
                        await load();
                      }}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-sm border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[var(--ink-secondary)] cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" aria-hidden="true" />
                      Send again
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </details>
  );
}
