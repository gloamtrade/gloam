import { FlowField } from "@/components/ui/FlowField";

/**
 * The mark at page scale, built from its own units: a 32 tile with a 9 corner,
 * and a 12 window set 4 from the top and 5 from the right. The window is not
 * filled with paper here, it holds the live field, so the page opens on the
 * one thing the brand is about: a window only its owner looks into.
 * Ink on paper by day, reversed by night, like the mark itself.
 */
export function HeroMark({ className = "" }: { className?: string }) {
  return (
    <div className={`relative aspect-square ${className}`}>
      {/* crop marks, as on a printer's plate */}
      <span aria-hidden className="brand-crop -left-[6%] -top-[6%] border-l border-t" />
      <span aria-hidden className="brand-crop -right-[6%] -top-[6%] border-r border-t" />
      <span aria-hidden className="brand-crop -bottom-[6%] -left-[6%] border-b border-l" />
      <span aria-hidden className="brand-crop -bottom-[6%] -right-[6%] border-b border-r" />
      <div className="brand-rise absolute inset-0 rounded-[28.125%] bg-foreground">
        <div className="brand-window absolute left-[46.875%] top-[12.5%] isolate h-[37.5%] w-[37.5%] overflow-hidden rounded-[29.2%] bg-background">
          <FlowField />
          <span className="brand-window-lip pointer-events-none absolute inset-0 rounded-[inherit]" aria-hidden />
        </div>
      </div>
    </div>
  );
}
