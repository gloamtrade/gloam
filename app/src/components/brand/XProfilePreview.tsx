"use client";

import { useState } from "react";
import { KIT, ThemedImage } from "@/components/brand/KitAsset";

/**
 * Our X profile at its real proportions: the 3:1 header, and the photo at a
 * quarter of the column, pulled up over the header's lower left the way X
 * draws it. "Safe zones" lays the rules over it: the bands some screens trim,
 * the corner the photo covers, and where words are safe.
 */
export function XProfilePreview() {
  const [zones, setZones] = useState(true);
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] text-mute">@gloamtrade, as X draws it</p>
        <button
          type="button"
          role="switch"
          aria-checked={zones}
          onClick={() => setZones((z) => !z)}
          className="group inline-flex h-10 items-center gap-2.5 rounded-full px-2 text-[13px] text-soft transition-colors hover:text-foreground sm:h-8"
        >
          Safe zones
          <span
            aria-hidden
            className={`relative h-[18px] w-[30px] rounded-full transition-colors duration-200 ${zones ? "bg-foreground" : "bg-surface-2"}`}
          >
            <span
              className={`absolute top-[3px] h-3 w-3 rounded-full bg-background shadow-sm transition-[left] duration-200 ease-[var(--ease-out)] ${
                zones ? "left-[15px]" : "left-[3px]"
              }`}
            />
          </span>
        </button>
      </div>

      <figure className="mt-3 overflow-hidden rounded-[20px] border border-line bg-panel">
        <div className="relative">
          <ThemedImage
            light={`${KIT}/social/gloam-x-header-light.png`}
            dark={`${KIT}/social/gloam-x-header-dark.png`}
            alt="The Gloam X header: the field, with the line Private money on public chains"
            width={1500}
            height={500}
            sizes="(max-width: 1024px) 100vw, 640px"
          />
          <div aria-hidden className={`x-zones absolute inset-0 transition-opacity duration-300 ${zones ? "opacity-100" : "opacity-0"}`}>
            <span className="x-zone-band absolute inset-x-0 top-0 h-[12%]" />
            <span className="x-zone-band absolute inset-x-0 bottom-0 h-[12%]" />
            <span className="x-zone-tag absolute right-2 top-[2.5%] sm:right-3">May be trimmed</span>
            <span className="x-zone-safe absolute bottom-[16%] left-[33%] right-[4%] top-[16%]">
              <span className="x-zone-tag absolute bottom-2 right-2 hidden sm:inline">Words go here</span>
            </span>
          </div>
        </div>

        <div className="relative px-[2.7%] pb-5 sm:pb-6">
          <div className="flex items-start justify-between gap-3">
            <div className="relative -mt-[15%] w-[25%] shrink-0">
              <div className="aspect-square overflow-hidden rounded-full border-[3px] border-panel bg-panel sm:border-4">
                <ThemedImage
                  light={`${KIT}/gloam-avatar-paper.png`}
                  dark={`${KIT}/gloam-avatar-ink.png`}
                  alt="The Gloam profile photo: the mark, centred"
                  width={800}
                  height={800}
                  sizes="160px"
                />
              </div>
              <span
                aria-hidden
                className={`x-zone-avatar pointer-events-none absolute -inset-[6%] rounded-full transition-opacity duration-300 ${zones ? "opacity-100" : "opacity-0"}`}
              />
            </div>
            <a
              href="https://x.com/gloamtrade"
              target="_blank"
              rel="noopener noreferrer"
              className="mt-3 inline-flex h-9 items-center rounded-full bg-foreground px-4 text-[13.5px] font-medium text-background transition-opacity hover:opacity-85"
            >
              Follow
            </a>
          </div>
          <p className="mt-2.5 text-[18px] font-medium leading-tight tracking-[-0.01em]">Gloam</p>
          <p className="text-[14px] text-mute">@gloamtrade</p>
          <p className="mt-2.5 text-[14.5px]">Private money on public chains.</p>
          <p className="mt-1 text-[14px] text-mute">gloam.trade</p>
        </div>
      </figure>
    </div>
  );
}
