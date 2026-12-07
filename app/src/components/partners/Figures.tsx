import type { ReactNode } from "react";

export type FigureItem = {
  label: string;
  value: string;
  sub?: ReactNode;
  /** The private-payment count, in the sealed green. */
  tone?: "sealed";
};

/**
 * The partner figures strip, the same in the portal (Overview) and in Admin >
 * Partners: the first figure set large, the rest beside it, hairlines between
 * them. Two across on phones; the first spans the row there.
 */
export function Figures({ items }: { items: FigureItem[] }) {
  const [lead, ...rest] = items;
  return (
    <div className="grid grid-cols-2 gap-px overflow-hidden rounded-[22px] border border-line bg-line shadow-card lg:grid-cols-[1.45fr_repeat(3,minmax(0,1fr))]">
      {lead && (
        <div className="col-span-2 lg:col-span-1">
          <Figure item={lead} lead />
        </div>
      )}
      {rest.map((item, i) => (
        // an odd last cell on phones spans the row, so no empty hairline square is left
        <div key={item.label} className={i === rest.length - 1 && rest.length % 2 === 1 ? "col-span-2 lg:col-span-1" : ""}>
          <Figure item={item} />
        </div>
      ))}
    </div>
  );
}

function Figure({ item, lead = false }: { item: FigureItem; lead?: boolean }) {
  return (
    <div className={`flex h-full min-w-0 flex-col bg-panel px-5 sm:px-6 ${lead ? "py-6 sm:py-8 lg:px-7" : "py-5 sm:py-7"}`}>
      <p className="truncate text-[13px] text-mute">{item.label}</p>
      <p
        title={item.value}
        className={`tnum truncate font-light leading-none ${item.tone === "sealed" ? "text-sealed" : "text-foreground"} ${
          lead ? "mt-5 text-[44px] tracking-[-0.035em] sm:text-[64px]" : "mt-4 text-[26px] tracking-[-0.025em] sm:text-[36px] lg:text-[29px] xl:text-[32px]"
        }`}
      >
        {item.value}
      </p>
      {item.sub && <p className="mt-auto line-clamp-3 pt-3 text-[12.5px] leading-snug text-mute">{item.sub}</p>}
    </div>
  );
}
