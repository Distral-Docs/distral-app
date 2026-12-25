import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { closeDialogSmoothly, useNativeDialog } from '../ui/platform';

// Keep the desktop rail preference independent of the transient phone sheet.
const wideQuery = '(min-width: 80rem)';
export function useDocumentPanel(defaultOpen: boolean) {
  const [compact, setCompact] = useState(() =>
    typeof window !== 'undefined' && !window.matchMedia(wideQuery).matches);
  const [rail, setRail] = useState(defaultOpen);
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    const query = window.matchMedia(wideQuery);
    const resize = () => {
      setSheet(false);
      setCompact(!query.matches);
    };
    query.addEventListener('change', resize);
    return () => query.removeEventListener('change', resize);
  }, []);
  const setOpen = compact ? setSheet : setRail;
  const toggle = useCallback(() => setOpen(open => !open), [setOpen]);
  const closeSheet = useCallback(() => setSheet(false), []);
  return { compact, open: compact ? sheet : rail, setOpen, toggle, closeSheet };
}

type PanelProps = {
  panel: ReturnType<typeof useDocumentPanel>;
  name: string;
  children: ReactNode;
};

export function DocumentPanel(props: PanelProps) {
  if (!props.panel.compact) return props.panel.open ? props.children : null;
  return <PanelSheet {...props} />;
}

// Mount the dialog and its native event listeners together, including on resize.
function PanelSheet({ panel, name, children }: PanelProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useNativeDialog(ref, panel.open, panel.closeSheet);
  return (
    <dialog
      ref={ref}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-label={name}
      className="app-dialog app-sheet-right"
      onClick={(event) => {
        if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey &&
            (event.target as Element).closest('[data-outline-link]')) ref.current?.close();
      }}
    >
      <div className="sticky top-0 z-10 flex items-center justify-between pl-5 pr-2 py-1 bg-[var(--bg-card)]">
        <span className="text-sm font-medium">{name}</span>
        <button
          type="button"
          aria-label={`Close ${name.toLowerCase()}`}
          onClick={() => { if (ref.current) void closeDialogSmoothly(ref.current); }}
          className="grid place-items-center size-10 rounded-sm hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
      {panel.open && children}
    </dialog>
  );
}
