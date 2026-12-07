"use client";

import Image from "next/image";
import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { FlowField } from "@/components/ui/FlowField";
import { KIT } from "@/components/brand/KitAsset";

/**
 * The /brand hero. The whole panel is ink, the way the mark is ink, and the
 * mark's window moves across it: wherever it goes, the ink opens onto the
 * daylight underneath (the silver field and the courier etching). It follows
 * a mouse and drifts on its own otherwise. Over it, real pieces of the kit
 * lie on the panel like a board: the X header, a post, the mark, the colours,
 * the type and a slide. They lean toward the pointer, each at its own depth.
 */
export function BrandHero() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let w = el.clientWidth;
    let h = el.clientHeight;
    const wide = () => w >= 1024;
    const rest = () => (wide() ? { x: w * 0.68, y: h * 0.5 } : { x: w * 0.6, y: h * 0.8 });
    let cur = rest();
    let target: { x: number; y: number } | null = null;
    const par = { x: 0, y: 0 };
    const parTo = { x: 0, y: 0 };
    let raf = 0;
    let visible = true;
    const t0 = performance.now();

    const paint = () => {
      el.style.setProperty("--wx", `${cur.x.toFixed(1)}px`);
      el.style.setProperty("--wy", `${cur.y.toFixed(1)}px`);
      el.style.setProperty("--px", par.x.toFixed(4));
      el.style.setProperty("--py", par.y.toFixed(4));
    };
    let last = t0;
    const frame = (now: number) => {
      raf = 0;
      // Eased by time, not by frame, so it moves the same at 30 or 120 frames a second.
      const dt = Math.min((now - last) / 1000, 0.25);
      last = now;
      const t = (now - t0) / 1000;
      const r = rest();
      const drift = wide()
        ? { x: r.x + w * 0.15 * Math.sin(t * 0.21), y: r.y + h * 0.12 * Math.sin(t * 0.29 + 1.1) }
        : { x: r.x + w * 0.22 * Math.sin(t * 0.25), y: r.y + h * 0.05 * Math.sin(t * 0.33 + 1.1) };
      const goal = target ?? drift;
      const k = 1 - Math.exp(-dt * (target ? 11 : 2.2));
      cur = { x: cur.x + (goal.x - cur.x) * k, y: cur.y + (goal.y - cur.y) * k };
      const kp = 1 - Math.exp(-dt * 4);
      par.x += (parTo.x - par.x) * kp;
      par.y += (parTo.y - par.y) * kp;
      paint();
      if (visible && !document.hidden) raf = requestAnimationFrame(frame);
    };
    const play = () => {
      if (reduce || raf || !visible || document.hidden) return;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const b = el.getBoundingClientRect();
      target = { x: e.clientX - b.left, y: e.clientY - b.top };
      parTo.x = (target.x / w - 0.5) * 2;
      parTo.y = (target.y / h - 0.5) * 2;
      if (reduce) {
        cur = { ...target };
        paint();
      }
    };
    const onLeave = () => {
      target = null;
      parTo.x = 0;
      parTo.y = 0;
      if (reduce) {
        cur = rest();
        paint();
      }
    };

    paint();
    play();
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerleave", onLeave);
    const ro = new ResizeObserver(() => {
      w = el.clientWidth;
      h = el.clientHeight;
      if (reduce || !target) {
        cur = rest();
        paint();
      }
    });
    ro.observe(el);
    const io = new IntersectionObserver(([e]) => {
      visible = !!e?.isIntersecting;
      play();
    });
    io.observe(el);
    const onVis = () => play();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerleave", onLeave);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  return (
    <section className="px-3 pt-2 sm:px-5 sm:pt-3">
      <div
        ref={ref}
        className="brand-hero theme-dark relative isolate mx-auto flex pb-6 lg:pb-0 max-w-[1440px] flex-col overflow-hidden rounded-[28px] text-foreground lg:block lg:h-[min(calc(100svh-84px),880px)] lg:min-h-[680px]"
      >
        {/* the horizon, faint on the ink everywhere */}
        <Image
          src={`${KIT}/gloam-courier-etching.png`}
          alt=""
          aria-hidden
          width={2048}
          height={768}
          priority
          sizes="100vw"
          className="pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-auto w-full opacity-[0.14]"
        />
        <div aria-hidden className="brand-grain pointer-events-none absolute inset-0 -z-10" />

        {/* the daylight under the ink, seen only through the window */}
        <div aria-hidden className="brand-world theme-light pointer-events-none absolute inset-0 -z-10">
          <FlowField />
          <Image
            src={`${KIT}/illustration/gloam-courier-etching-paper.png`}
            alt=""
            width={2048}
            height={768}
            sizes="100vw"
            priority
            className="absolute inset-x-0 bottom-0 h-auto w-full mix-blend-multiply"
          />
        </div>
        <span aria-hidden className="brand-frame pointer-events-none absolute left-0 top-0 -z-10" />

        {/* the board: real pieces of the kit */}
        <div className="relative order-2 -mt-4 h-[clamp(330px,95vw,430px)] lg:absolute lg:inset-0 lg:h-auto" aria-hidden>
          <Card className="left-[8%] top-[6%] w-[78%] lg:left-[51%] lg:top-[13%] lg:w-[clamp(300px,33vw,540px)]" depth={16} rot={-5} delay={120}>
            <Shot src={`${KIT}/social/gloam-x-header-light.png`} w={1500} h={500} sizes="(min-width: 1024px) 540px, 78vw" />
          </Card>
          <Card className="right-[5%] top-[34%] w-[36%] lg:right-[3.5%] lg:top-[40%] lg:w-[clamp(150px,15vw,250px)]" depth={30} rot={7} delay={260}>
            <Shot src={`${KIT}/social/gloam-post-payroll-live-1080x1350-dark.png`} w={1080} h={1350} sizes="(min-width: 1024px) 250px, 36vw" />
          </Card>
          <Card className="left-[10%] top-[44%] w-[27%] lg:left-[47%] lg:top-[50%] lg:w-[clamp(96px,9vw,150px)]" depth={42} rot={-10} delay={380}>
            <div className="brand-shot grid aspect-square place-items-center rounded-[24%] bg-[#FFFFFF]">
              <svg viewBox="0 0 32 32" className="w-[52%]">
                <rect width="32" height="32" rx="9" fill="#0B0C0E" />
                <rect x="15" y="4" width="12" height="12" rx="3.5" fill="#FFFFFF" />
              </svg>
            </div>
          </Card>
          <Card className="hidden lg:block lg:left-[59%] lg:top-[67%] lg:w-[clamp(230px,21vw,340px)]" depth={24} rot={4} delay={500}>
            <div className="brand-shot flex h-[clamp(96px,9vw,132px)] overflow-hidden rounded-[14px]">
              {[
                ["Ink", "#0B0C0E", "w-[26%]", true],
                ["Paper", "#FFFFFF", "w-[26%]", false],
                ["Graphite", "#F3F4F5", "w-[22%]", false],
                ["Graphite 3", "#5F636A", "w-[18%]", true],
                ["", "#2E7D53", "w-[8%]", true],
              ].map(([n, hex, cls, dark]) => (
                <span
                  key={hex as string}
                  className={`${cls} flex flex-col justify-end p-2.5 text-[10px] leading-tight ${dark ? "text-white/70" : "text-[#5F636A]"}`}
                  style={{ background: hex as string }}
                >
                  {n && (
                    <>
                      <span>{n}</span>
                      <span className="tnum opacity-70">{hex}</span>
                    </>
                  )}
                </span>
              ))}
            </div>
          </Card>
          <Card className="hidden lg:block lg:right-[4%] lg:top-[7%] lg:w-[clamp(120px,10.5vw,168px)]" depth={36} rot={9} delay={640}>
            <div className="brand-shot flex aspect-[4/5] flex-col justify-between rounded-[14px] bg-[#17181B] p-4 text-[#F4F5F6]">
              <span className="text-[clamp(52px,5vw,80px)] font-light leading-none tracking-[-0.05em]">Aa</span>
              <span className="text-[11px] text-[#9B9FA6]">Aeonik Light, Regular, Medium</span>
            </div>
          </Card>
          <Card className="hidden lg:block lg:-bottom-[4%] lg:left-[22%] lg:w-[clamp(260px,25vw,420px)]" depth={10} rot={-3} delay={760}>
            <Shot src={`${KIT}/presentation/gloam-deck-cover-light.png`} w={1920} h={1080} sizes="420px" />
          </Card>
        </div>

        {/* words */}
        <div className="relative order-1 px-6 pt-14 sm:px-10 sm:pt-16 lg:absolute lg:left-0 lg:top-0 lg:max-w-[46%] lg:px-14 lg:pt-[clamp(56px,11vh,120px)]">
          <h1 className="brand-blend text-[clamp(60px,9vw,150px)] font-light leading-[0.9] tracking-[-0.045em]">
            Gloam
            <br />
            brand kit
          </h1>
          <p className="brand-blend mt-7 max-w-[34ch] text-[16px] leading-relaxed text-soft sm:text-[17px]">
            The mark, colour, type, socials, slides and press. For anything with our name on it.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-3">
            <a href={`${KIT}/gloam-brand-kit.zip`} download className="btn btn-ink btn-lg">
              Download the kit
            </a>
            <span className="brand-blend tnum text-[13px] text-mute">57 files, about 10 MB</span>
          </div>
        </div>

        <span aria-hidden className="pointer-events-none absolute inset-0 z-20 rounded-[inherit] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)]" />
      </div>
    </section>
  );
}

function Card({
  className,
  depth,
  rot,
  delay,
  children,
}: {
  className: string;
  depth: number;
  rot: number;
  delay: number;
  children: ReactNode;
}) {
  return (
    <div className={`brand-card absolute ${className}`} style={{ "--d": depth, "--r": `${rot}deg`, "--delay": `${delay}ms` } as CSSProperties}>
      <div className="brand-card-in">
        <div className="brand-card-float">{children}</div>
      </div>
    </div>
  );
}

function Shot({ src, w, h, sizes }: { src: string; w: number; h: number; sizes: string }) {
  return (
    <div className="brand-shot overflow-hidden rounded-[12px]">
      <Image src={src} alt="" width={w} height={h} sizes={sizes} priority className="block h-auto w-full" />
    </div>
  );
}
