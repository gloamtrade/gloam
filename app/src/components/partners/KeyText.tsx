/**
 * A Gloam API key as the partner pages show it: the prefix and the ends in
 * ink, the middle as quiet dots. The same object in the /partners hero and in
 * every row of the portal's keys, so the key reads as the product. Takes a
 * key's display form ("gloam_live_7f3a…c21e"), never a secret.
 */
export function KeyText({ display, className = "", dots = 16 }: { display: string; className?: string; dots?: number }) {
  const m = /^(gloam_(?:live|test)_)(.*)$/.exec(display);
  const prefix = m?.[1] ?? "";
  const rest = m?.[2] ?? display;
  const [head = "", tail = ""] = rest.split("…");
  const groups = Math.max(1, Math.round(dots / 4));
  return (
    <span className={`tnum inline-flex min-w-0 items-baseline whitespace-nowrap ${className}`} aria-label={`API key ${display}`}>
      <span aria-hidden className="text-foreground">
        {prefix}
        {head}
      </span>
      <span aria-hidden className="mx-[0.5em] inline-flex items-center gap-[0.5em] self-center">
        {Array.from({ length: groups }).map((_, i) => (
          <span key={i} className="inline-flex items-center gap-[0.16em]">
            {[0, 1, 2, 3].map((d) => (
              <i key={d} className="block h-[0.21em] w-[0.21em] rounded-full bg-mute/80" />
            ))}
          </span>
        ))}
      </span>
      <span aria-hidden className="text-foreground">{tail}</span>
    </span>
  );
}
