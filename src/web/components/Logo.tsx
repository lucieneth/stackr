/** Three bars on top of each other, the same as in the icon of the page. */
export function Logo({ className = 'h-6' }: { className?: string }) {
  return (
    <svg viewBox="0 0 18 18" className={className} aria-hidden>
      <g fill="var(--color-main)">
        <rect width="18" height="4.5" rx="2.25" opacity=".45" />
        <rect y="6.75" width="18" height="4.5" rx="2.25" opacity=".7" />
        <rect y="13.5" width="18" height="4.5" rx="2.25" />
      </g>
    </svg>
  );
}
