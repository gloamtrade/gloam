"use client";

/**
 * A wait that moves money from one network to another, drawn as the route it
 * takes instead of a list of steps: each stop's logo in a row, the legs between
 * them filling as it goes, a dot travelling the leg it is on, the stop it is at
 * picked out and the ones to come quiet. One line under it says what is
 * happening now, with how long it has taken once that is more than a moment.
 */
import { Fragment, useEffect, useState } from "react";
import { Mark } from "@/components/Logo";
import { Spinner } from "@/components/ui/Spinner";
import { chainLogoSrc } from "@/lib/chainLogo";

/** A network on the route (by its chain id or its own logo), or the private balance at the end. */
export type RouteStop = { name: string; chainId?: number; logo?: string; private?: boolean };

const SIZE = 32;

function StopLogo({ stop }: { stop: RouteStop }) {
  if (stop.private) {
    return (
      <span className="grid place-items-center rounded-full bg-sealed-soft" style={{ width: SIZE, height: SIZE }}>
        <Mark size={18} />
      </span>
    );
  }
  return (
    <span className="relative inline-block overflow-hidden rounded-full" style={{ width: SIZE, height: SIZE }}>
      {stop.chainId !== undefined ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element -- small local logos */}
          <img src={chainLogoSrc(stop.chainId)} alt="" width={SIZE} height={SIZE} className="h-full w-full object-cover dark:hidden" />
          {/* eslint-disable-next-line @next/next/no-img-element -- small local logos */}
          <img src={chainLogoSrc(stop.chainId, true)} alt="" width={SIZE} height={SIZE} className="hidden h-full w-full object-cover dark:block" />
        </>
      ) : (
        // eslint-disable-next-line @next/next/no-img-element -- small local logos
        <img src={stop.logo} alt="" width={SIZE} height={SIZE} className="h-full w-full object-cover" />
      )}
    </span>
  );
}

/** "0:42" once a wait has run 5 seconds, else null. Counted from when the route first shows. */
function useElapsed(): string | null {
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const t = window.setInterval(() => setSecs(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => window.clearInterval(t);
  }, []);
  return secs >= 5 ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}` : null;
}

/**
 * `where` is where the money is: a whole number at that stop (0 the first), a
 * half between two (1.5: on its way from the second stop to the third).
 */
export function RouteStream({
  stops,
  where,
  step,
  detail,
  className = "",
}: {
  stops: RouteStop[];
  where: number;
  step: string;
  detail?: string;
  className?: string;
}) {
  const elapsed = useElapsed();
  return (
    <div role="status" aria-live="polite" className={`rounded-[16px] bg-surface px-4 py-4 ${className}`}>
      <ol className="flex items-start" aria-label={stops.map((s) => s.name).join(" to ")}>
        {stops.map((s, i) => {
          const passed = i < where;
          const here = i === where;
          const leg = i > 0 ? { done: where >= i, moving: where > i - 1 && where < i } : null;
          return (
            <Fragment key={`${s.name}-${i}`}>
              {leg && (
                <li aria-hidden className="relative mx-1.5 mt-[15px] h-[2px] min-w-6 flex-1 rounded-full bg-line">
                  <span
                    className={`absolute inset-0 origin-left rounded-full bg-foreground transition-transform duration-500 ease-out motion-reduce:transition-none ${leg.done ? "scale-x-100" : "scale-x-0"}`}
                  />
                  {leg.moving && <span className="gl-route-dot absolute top-1/2 h-2 w-2 -translate-y-1/2 rounded-full bg-foreground motion-reduce:hidden" />}
                </li>
              )}
              <li
                aria-current={here ? "step" : undefined}
                className={`flex w-[68px] shrink-0 flex-col items-center gap-1.5 text-center transition-opacity duration-300 ${passed || here ? "opacity-100" : "opacity-40"}`}
              >
                <span className={`rounded-full ${here ? "ring-2 ring-foreground ring-offset-2 ring-offset-surface motion-safe:animate-pulse" : ""}`}>
                  <StopLogo stop={s} />
                </span>
                <span className={`text-[11.5px] leading-tight ${here ? "text-foreground" : "text-mute"}`}>{s.name}</span>
              </li>
            </Fragment>
          );
        })}
      </ol>
      <p className="mt-4 flex items-center gap-2 text-[13.5px] leading-snug text-foreground">
        <Spinner />
        <span className="min-w-0">{step}</span>
        {elapsed && <span className="ml-auto shrink-0 text-[12px] tabular-nums text-mute">{elapsed}</span>}
      </p>
      {detail && <p className="mt-0.5 pl-[22px] text-[12.5px] text-mute">{detail}</p>}
      <p className="mt-2 pl-[22px] text-[12px] text-mute">Keep this tab open.</p>
    </div>
  );
}
