/**
 * Distral logo. The artwork lives in public/brand/ and is generated from
 * brand/source/ by scripts/make-icons.py. Each component renders the light and
 * the dark variant; CSS shows the one that matches the theme.
 */
export function BrandMark({ className = 'w-6 h-6' }: { className?: string }) {
  return (
    <span className={`inline-block shrink-0 ${className}`} aria-hidden="true">
      <img src="/brand/mark-light.png" alt="" draggable={false} className="brand-light w-full h-full object-contain" />
      <img src="/brand/mark-dark.png" alt="" draggable={false} className="brand-dark w-full h-full object-contain" />
    </span>
  );
}

/** Mark plus "distral docs". Set the height; the width follows. */
export function BrandWordmark({ className = 'h-6' }: { className?: string }) {
  return (
    <span className={`inline-block shrink-0 ${className}`} role="img" aria-label="Distral Docs">
      <img src="/brand/wordmark-light.png" alt="" draggable={false} className="brand-light h-full w-auto" />
      <img src="/brand/wordmark-dark.png" alt="" draggable={false} className="brand-dark h-full w-auto" />
    </span>
  );
}
