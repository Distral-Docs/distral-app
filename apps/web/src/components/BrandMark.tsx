/**
 * Distral logo. The mark's artwork lives in public/brand/ and is generated from
 * brand/source/ by scripts/make-icons.py. BrandMark renders the light and the
 * dark variant; CSS shows the one that matches the theme.
 */
export function BrandMark({ className = 'w-6 h-6' }: { className?: string }) {
  return (
    <span className={`inline-block shrink-0 ${className}`} aria-hidden="true">
      <img src="/brand/mark-light.png" alt="" draggable={false} className="brand-light w-full h-full object-contain" />
      <img src="/brand/mark-dark.png" alt="" draggable={false} className="brand-dark w-full h-full object-contain" />
    </span>
  );
}

/**
 * The mark plus "Distral Docs" set in the app's own font. Live text rather than
 * an image, so it follows the theme, scales cleanly and stays selectable.
 * `markClassName` sizes the mark; `textClassName` sizes the name.
 */
export function BrandWordmark({
  markClassName = 'w-7 h-7',
  textClassName = 'text-[17px]',
}: {
  markClassName?: string;
  textClassName?: string;
}) {
  return (
    <span className="inline-flex items-center gap-2 shrink-0 min-w-0">
      <BrandMark className={markClassName} />
      <span className={`leading-none tracking-[-0.025em] whitespace-nowrap ${textClassName}`}>
        <span className="font-semibold text-[var(--ink-primary)]">Distral</span>{' '}
        <span className="font-normal text-[var(--ink-muted)]">Docs</span>
      </span>
    </span>
  );
}
