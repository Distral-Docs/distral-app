import { useEffect, useRef, useState } from 'react';
import { Puzzle } from 'lucide-react';
import type { ExtensionBlockInfo } from '../api';
import type { ThemeMode } from '../ui/platform';
import { BLOCK_API_VERSION, parseFrameMessage } from '../ui/extension-blocks';

/**
 * An extension's editor block, in an iframe sandboxed without same-origin access: it can run its
 * own scripts but can't read Distral's cookies, storage or page. It gets its source and the theme
 * by postMessage, and may ask to resize. When `onSourceChange` is given and the block is editable,
 * it may also replace its source; that only changes the editor's draft, which the person saves.
 */
export function ExtensionBlockFrame({
  block,
  source,
  theme,
  onSourceChange,
}: {
  block: ExtensionBlockInfo;
  source: string;
  theme: ThemeMode;
  onSourceChange?: (source: string) => void;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(block.default_height);
  const editable = Boolean(onSourceChange) && block.editable;
  const latest = useRef({ source, theme, editable, onSourceChange });
  latest.current = { source, theme, editable, onSourceChange };
  // The last source the block sent us, so echoing it back doesn't restart the block.
  const fromFrame = useRef<string | null>(null);

  const post = (message: unknown) => {
    // The frame's origin is opaque (sandboxed), so '*' is the only target that reaches it; the
    // message goes to this one window only.
    frameRef.current?.contentWindow?.postMessage(message, '*');
  };
  const sendInit = () =>
    post({
      type: 'distral:block:init',
      api_version: BLOCK_API_VERSION,
      source: latest.current.source,
      editable: latest.current.editable,
      theme: latest.current.theme === 'dark' ? 'dark' : 'light',
    });

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!frameRef.current || e.source !== frameRef.current.contentWindow) return;
      const msg = parseFrameMessage(e.data);
      if (!msg) return;
      if (msg.type === 'distral:block:ready') sendInit();
      else if (msg.type === 'distral:block:resize') setHeight(msg.height);
      else if (msg.type === 'distral:block:update' && latest.current.editable) {
        fromFrame.current = msg.source;
        latest.current.onSourceChange?.(msg.source);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    post({ type: 'distral:block:theme', theme: theme === 'dark' ? 'dark' : 'light' });
  }, [theme]);

  // Source edited outside the block (the code field in the editor): start the block again with it.
  useEffect(() => {
    if (fromFrame.current === source) return;
    fromFrame.current = null;
    sendInit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  return (
    <figure className="my-4 rounded-lg border border-[var(--border-subtle)] overflow-hidden bg-[var(--bg-card)]">
      <iframe
        ref={frameRef}
        src={block.url}
        title={`${block.title} (from ${block.extension_name})`}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        loading="lazy"
        onLoad={sendInit}
        style={{ height }}
        className="block w-full border-0 bg-transparent"
      />
      <figcaption className="flex items-center gap-1.5 px-3 py-1.5 border-t border-[var(--border-subtle)] text-2xs text-[var(--ink-muted)]">
        <Puzzle className="w-3 h-3" aria-hidden="true" />
        <span>
          {block.title}, from {block.extension_name}
        </span>
      </figcaption>
    </figure>
  );
}
