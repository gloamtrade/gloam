/**
 * The mark's construction, drawn like a plate: the 32 unit grid, the 9 corner,
 * the 12 window (w) set 4 down and 5 in, and the clear space of one w all round.
 * Drawn in currentColor, so it follows the theme.
 */
export function MarkConstruction({ className = "" }: { className?: string }) {
  const minor = Array.from({ length: 33 }, (_, i) => i);
  const major = minor.filter((i) => i % 4 === 0);
  const dim = { stroke: "currentColor", strokeOpacity: 0.55, strokeWidth: 0.14 };
  const label = { fill: "var(--mute)", fontSize: 2.1, textAnchor: "middle" as const };
  return (
    <svg
      viewBox="-13 -13 58 58"
      className={`h-auto w-full text-foreground ${className}`}
      role="img"
      aria-label="How the mark is built: a 32 unit tile with a corner of 9, a window of 12 set 4 from the top and 5 from the right, and clear space of one window on every side."
    >
      <defs>
        <clipPath id="mc-tile">
          <rect width="32" height="32" rx="9" />
        </clipPath>
      </defs>

      {/* clear space */}
      <rect x="-12" y="-12" width="56" height="56" fill="none" stroke="currentColor" strokeOpacity="0.4" strokeWidth="0.14" strokeDasharray="0.8 0.8" />
      <rect x="-12" y="-12" width="12" height="12" fill="currentColor" fillOpacity="0.06" />
      <rect x="32" y="32" width="12" height="12" fill="currentColor" fillOpacity="0.06" />
      <text x="-6" y="-5.2" {...label}>w</text>
      <text x="38" y="38.8" {...label}>w</text>

      {/* the unit grid, under the tile */}
      <g stroke="currentColor" strokeWidth="0.05">
        {minor.map((i) => (
          <g key={i} strokeOpacity={i % 4 === 0 ? 0.22 : 0.09}>
            <line x1={i} y1="0" x2={i} y2="32" />
            <line x1="0" y1={i} x2="32" y2={i} />
          </g>
        ))}
      </g>

      {/* tile and window */}
      <rect width="32" height="32" rx="9" fill="currentColor" />
      <rect x="15" y="4" width="12" height="12" rx="3.5" fill="var(--surface)" />

      {/* the grid again, faint, across the ink */}
      <g clipPath="url(#mc-tile)" stroke="var(--surface)" strokeWidth="0.05" strokeOpacity="0.16">
        {major.map((i) => (
          <g key={i}>
            <line x1={i} y1="0" x2={i} y2="32" />
            <line x1="0" y1={i} x2="32" y2={i} />
          </g>
        ))}
      </g>

      {/* corner radius */}
      <circle cx="9" cy="9" r="9" fill="none" stroke="var(--surface)" strokeOpacity="0.55" strokeWidth="0.14" strokeDasharray="0.6 0.6" />
      <line x1="9" y1="9" x2="2.64" y2="2.64" stroke="var(--surface)" strokeOpacity="0.55" strokeWidth="0.14" />
      <circle cx="9" cy="9" r="0.35" fill="var(--surface)" fillOpacity="0.7" />
      <text x="9.6" y="12.4" fontSize="2.1" fill="var(--surface)" fillOpacity="0.75">9</text>

      {/* window inset from the top */}
      <line x1="21" y1="0.4" x2="21" y2="3.6" stroke="var(--surface)" strokeOpacity="0.55" strokeWidth="0.14" />
      <text x="22" y="2.8" fontSize="1.8" fill="var(--surface)" fillOpacity="0.75">4</text>
      <text x="21" y="10.8" {...label} fontSize="2.6">w</text>

      {/* dimensions above */}
      <g {...dim}>
        <line x1="15" y1="-4" x2="27" y2="-4" />
        <line x1="15" y1="-5" x2="15" y2="-3" />
        <line x1="27" y1="-5" x2="27" y2="-3" />
        <line x1="27" y1="-4" x2="32" y2="-4" />
        <line x1="32" y1="-5" x2="32" y2="-3" />
        <line x1="15" y1="-2.4" x2="15" y2="3.4" strokeDasharray="0.4 0.4" strokeOpacity="0.3" />
        <line x1="27" y1="-2.4" x2="27" y2="3.4" strokeDasharray="0.4 0.4" strokeOpacity="0.3" />
      </g>
      <text x="21" y="-5.4" {...label}>12</text>
      <text x="29.5" y="-5.4" {...label}>5</text>

      {/* dimension below */}
      <g {...dim}>
        <line x1="0" y1="36" x2="32" y2="36" />
        <line x1="0" y1="35" x2="0" y2="37" />
        <line x1="32" y1="35" x2="32" y2="37" />
      </g>
      <text x="16" y="39.4" {...label}>32</text>
    </svg>
  );
}
