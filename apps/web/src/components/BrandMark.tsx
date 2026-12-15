export function BrandMark({ className = 'w-6 h-6' }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect width="32" height="32" rx="8" fill="var(--brand-surface)" />
      <rect
        x="0.75"
        y="0.75"
        width="30.5"
        height="30.5"
        rx="7.25"
        stroke="var(--brand-ring)"
        strokeWidth="1.5"
      />
      <path
        d="M9.5 9.5h6.75c4.694 0 8.25 2.86 8.25 6.5s-3.556 6.5-8.25 6.5H9.5V9.5Z"
        fill="#F9FAFB"
      />
      <path
        d="M13.25 13v6h2.75c2.65 0 4.25-1.22 4.25-3s-1.6-3-4.25-3h-2.75Z"
        fill="var(--brand-surface)"
      />
      <circle cx="24" cy="23.5" r="2.25" fill="#3B82F6" />
    </svg>
  );
}
