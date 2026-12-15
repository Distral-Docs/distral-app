export function BrandMark({ className = 'w-6 h-6' }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect width="32" height="32" rx="7" fill="var(--signal-red)" />
      {/* Balanced Swiss rail bar */}
      <rect x="6" y="14.6" width="20" height="2.8" rx="0.7" fill="#FFFFFF" />
      {/* Precision D/station-arrow geometry */}
      <path
        d="M11 8.5h5.5c4.55 0 7.75 3.15 7.75 7.5s-3.2 7.5-7.75 7.5H11V8.5Zm3.4 3.3v8.4h2.1c2.55 0 4.3-1.65 4.3-4.2s-1.75-4.2-4.3-4.2h-2.1Z"
        fill="#FFFFFF"
      />
      <rect x="6.5" y="10.2" width="2.6" height="11.6" rx="0.6" fill="#FFFFFF" />
    </svg>
  );
}
