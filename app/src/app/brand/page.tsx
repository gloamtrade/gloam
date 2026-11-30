import type { Metadata } from "next";
import Image from "next/image";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { Mark } from "@/components/Logo";
import { SealedField } from "@/components/ui/SealedField";
import { SealDots } from "@/components/ui/SealDots";
import { ArrowUpRight } from "@/components/ui/ArrowUpRight";
import { CopyValue } from "@/components/brand/CopyValue";
import { AssetFigure, KIT, KitPill, ThemedImage, type KitFile } from "@/components/brand/KitAsset";
import { LockupDiagram } from "@/components/brand/LockupDiagram";
import { HeroMark } from "@/components/brand/HeroMark";
import { BrandIndex } from "@/components/brand/BrandIndex";
import { MarkConstruction } from "@/components/brand/MarkConstruction";
import { XProfilePreview } from "@/components/brand/XProfilePreview";

export const metadata: Metadata = {
  title: "Brand",
  description:
    "The Gloam brand: the mark, colour, type, the field and the etching, voice and interface, plus X and LinkedIn sizes with safe zones, post templates, slides, wallpapers and press screenshots. Download the brand kit.",
};

const SECTIONS = [
  ["logo", "Logo"],
  ["colour", "Colour"],
  ["type", "Type"],
  ["atmosphere", "Field and etching"],
  ["voice", "Voice"],
  ["interface", "Interface"],
  ["socials", "Socials"],
  ["kit", "Slides and press"],
  ["downloads", "Downloads"],
] as const;

const S = `${KIT}/social`;
const P = `${KIT}/presentation`;
const W = `${KIT}/wallpapers`;
const PR = `${KIT}/press`;

/** Light + dark pair of files, as two pills. */
const pair = (base: string, ext = "png", labels: [string, string] = ["Light", "Dark"]): KitFile[] => [
  { label: labels[0], href: `${base}-light.${ext}` },
  { label: labels[1], href: `${base}-dark.${ext}` },
];
/** The four post files: wide and tall, light and dark. */
const posts = (name: string, ext = "png"): KitFile[] => [
  { label: "16:9", href: `${S}/${name}-1200x675-light.${ext}` },
  { label: "16:9 dark", href: `${S}/${name}-1200x675-dark.${ext}` },
  { label: "4:5", href: `${S}/${name}-1080x1350-light.${ext}` },
  { label: "4:5 dark", href: `${S}/${name}-1080x1350-dark.${ext}` },
];

const PRESS = [
  { id: "landing", title: "Landing page", alt: "The Gloam landing page hero" },
  { id: "payroll", title: "Payroll", alt: "The Gloam payroll screen with a four person pay list" },
  { id: "vault", title: "Vault", alt: "The Gloam vault screen with a private balance" },
  { id: "docs", title: "Docs", alt: "The Gloam docs overview page" },
] as const;

type Swatch = { name: string; role: string; hex: string; rgb: string };

const NEUTRALS: Swatch[] = [
  { name: "Ink", role: "Type, the mark, the one primary action", hex: "#0B0C0E", rgb: "11 12 14" },
  { name: "Paper", role: "Ground and space", hex: "#FFFFFF", rgb: "255 255 255" },
  { name: "Graphite 1", role: "Surfaces, tiles, wells", hex: "#F3F4F5", rgb: "243 244 245" },
  { name: "Graphite 2", role: "Hairlines", hex: "#E4E6E9", rgb: "228 230 233" },
  { name: "Graphite 3", role: "Secondary text", hex: "#5F636A", rgb: "95 99 106" },
  { name: "Night", role: "The dark ground", hex: "#08090A", rgb: "8 9 10" },
];
const SIGNAL: Swatch[] = [
  { name: "Gloam green", role: "Private, sealed, verified, paid", hex: "#2E7D53", rgb: "46 125 83" },
  { name: "Green tint", role: "Behind a sealed badge", hex: "#E6F2EA", rgb: "230 242 234" },
  { name: "Green on night", role: "The sealed signal in dark mode", hex: "#8FD3AD", rgb: "143 211 173" },
];

const SCALE = [
  { name: "Display XL", spec: "Light 300, 88 / 1.02, -2.8%", cls: "text-[clamp(36px,4.4vw,56px)] font-light leading-[1.02] tracking-[-0.028em]", sample: "Private money" },
  { name: "Display L", spec: "Light 300, 58 / 1.06, -2.2%", cls: "text-[clamp(28px,3vw,40px)] font-light leading-[1.06] tracking-[-0.022em]", sample: "Run payroll in one upload" },
  { name: "Display M", spec: "Light 300, 40 / 1.1, -1.8%", cls: "text-[clamp(24px,2.4vw,30px)] font-light leading-[1.1] tracking-[-0.018em]", sample: "Your private balance" },
  { name: "Title", spec: "Regular 400, 20 / 1.3", cls: "text-[20px] leading-[1.3] tracking-[-0.01em]", sample: "October payroll, 5 people" },
  { name: "Body", spec: "Regular 400, 15 / 1.55", cls: "text-[15px] leading-[1.55]", sample: "Gloam pays everyone from your private balance and sends each payment for you." },
  { name: "Label", spec: "Medium 500, 11, caps, +8%", cls: "text-[11px] font-medium uppercase tracking-[0.08em] text-mute", sample: "Private balance" },
];

const WORDS: [string, string][] = [
  ["Private balance", "Shielded note, UTXO"],
  ["Add money privately", "Shield into the pool"],
  ["Cash out", "Unshield, withdraw to EOA"],
  ["Claim link", "Bearer ticket"],
  ["Gloam address", "Receive tag, stealth meta-address"],
  ["Prove what you hold", "Selective disclosure"],
  ["Hide my wallet", "Use the relayer"],
  ["Private transfer", "Nullifier, commitment, Merkle root"],
];

/** Every size we post at, with the ratio drawn to scale. */
type Spec = { name: string; w: number; h: number; ratio: string; note: string; circle?: boolean };
const X_SPECS: Spec[] = [
  { name: "Profile photo", w: 400, h: 400, ratio: "1:1", note: "Cropped to a circle. Keep the mark centred with room around it. Up to 2 MB.", circle: true },
  { name: "Header", w: 1500, h: 500, ratio: "3:1", note: "The photo covers the lower left. Some screens trim about 60 px top and bottom." },
  { name: "Post, wide", w: 1200, h: 675, ratio: "16:9", note: "Shows whole in the feed. Our default for announcements." },
  { name: "Post, tall", w: 1080, h: 1350, ratio: "4:5", note: "Takes more of the feed on a phone. One idea, set large." },
  { name: "Link card", w: 1200, h: 630, ratio: "1.91:1", note: "Every gloam.trade link. X shows cards at 2:1, so it trims 15 px top and bottom." },
  { name: "Film", w: 1920, h: 1080, ratio: "16:9", note: "With a poster frame. We never cut vertical." },
];
const LINKEDIN_SPECS: Spec[] = [
  { name: "Banner", w: 1584, h: 396, ratio: "4:1", note: "The photo sits lower left here too. Keep words right of centre." },
  { name: "Profile photo", w: 400, h: 400, ratio: "1:1", note: "The same file as on X.", circle: true },
];

const DOWNLOAD_GROUPS: { title: string; items: { label: string; meta?: string; files: KitFile[] }[] }[] = [
  {
    title: "Logo",
    items: [
      {
        label: "Mark",
        files: [
          { label: "SVG", href: `${KIT}/gloam-mark.svg` },
          { label: "White SVG", href: `${KIT}/gloam-mark-white.svg` },
          { label: "PNG", href: `${KIT}/gloam-mark-1024.png` },
          { label: "White PNG", href: `${KIT}/gloam-mark-white-1024.png` },
        ],
      },
      {
        label: "Wordmark",
        files: [
          { label: "SVG", href: `${KIT}/gloam-wordmark.svg` },
          { label: "White SVG", href: `${KIT}/gloam-wordmark-white.svg` },
          { label: "PNG", href: `${KIT}/gloam-wordmark-ink@4x.png` },
          { label: "White PNG", href: `${KIT}/gloam-wordmark-white@4x.png` },
        ],
      },
      {
        label: "Partner lockup",
        meta: "SVG",
        files: [
          { label: "Ink", href: `${KIT}/gloam-partner-lockup.svg` },
          { label: "White", href: `${KIT}/gloam-partner-lockup-white.svg` },
          { label: "Guides", href: `${KIT}/gloam-partner-lockup-guides.svg` },
        ],
      },
    ],
  },
  {
    title: "Social",
    items: [
      {
        label: "Profile photo",
        meta: "800 × 800",
        files: [
          { label: "Paper", href: `${KIT}/gloam-avatar-paper.png` },
          { label: "Ink", href: `${KIT}/gloam-avatar-ink.png` },
        ],
      },
      {
        label: "X header",
        meta: "1500 × 500",
        files: [...pair(`${S}/gloam-x-header`), { label: "Etching", href: `${KIT}/gloam-x-banner.png` }],
      },
      { label: "LinkedIn banner", meta: "1584 × 396", files: pair(`${S}/gloam-linkedin-banner`) },
      { label: "Post template", meta: "Editable SVG", files: posts("gloam-post-template", "svg") },
      { label: "Private payroll is live", meta: "Example post", files: posts("gloam-post-payroll-live") },
      { label: "Private money on public chains", meta: "Example post", files: posts("gloam-post-private-money") },
    ],
  },
  {
    title: "Presentation",
    items: [
      { label: "Cover", meta: "1920 × 1080", files: pair(`${P}/gloam-deck-cover`) },
      { label: "Section divider", meta: "1920 × 1080", files: pair(`${P}/gloam-deck-divider`) },
      { label: "Closing, with the etching", meta: "1920 × 1080", files: pair(`${P}/gloam-deck-closing`) },
    ],
  },
  {
    title: "Wallpapers",
    items: [
      {
        label: "Desktop",
        meta: "2880 × 1800",
        files: [
          { label: "Field", href: `${W}/gloam-wallpaper-desktop-field.jpg` },
          { label: "Etching", href: `${W}/gloam-wallpaper-desktop-etching.jpg` },
        ],
      },
      {
        label: "Phone",
        meta: "1179 × 2556",
        files: [
          { label: "Field", href: `${W}/gloam-wallpaper-phone-field.jpg` },
          { label: "Etching", href: `${W}/gloam-wallpaper-phone-etching.jpg` },
        ],
      },
    ],
  },
  {
    title: "Press",
    items: PRESS.map((p) => ({ label: p.title, meta: "3200 × 2160", files: pair(`${PR}/gloam-press-${p.id}`) })),
  },
  {
    title: "Illustration and email",
    items: [
      {
        label: "The courier etching",
        meta: "2048 × 768",
        files: [
          { label: "Ink", href: `${KIT}/gloam-courier-etching.png` },
          { label: "Paper", href: `${KIT}/illustration/gloam-courier-etching-paper.png` },
        ],
      },
      {
        label: "Email signature",
        files: [
          { label: "HTML", href: `${KIT}/email/gloam-email-signature.html` },
          { label: "Preview", href: `${KIT}/email/gloam-email-signature-preview.png` },
        ],
      },
    ],
  },
];

function Section({
  id,
  title,
  lede,
  children,
}: {
  id: string;
  title: string;
  lede: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-36">
      <h2 className="t-display-l">{title}</h2>
      <p className="mt-4 max-w-[52ch] text-[16px] leading-relaxed text-mute">{lede}</p>
      <div className="mt-10 sm:mt-12">{children}</div>
    </section>
  );
}

function SubHead({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
      <h3 className="text-[22px] font-light tracking-[-0.012em]">{title}</h3>
      {children && <p className="max-w-[52ch] text-[14px] leading-relaxed text-mute">{children}</p>}
    </div>
  );
}

function Download({ file, children }: { file: string; children: React.ReactNode }) {
  return (
    <a
      href={`${KIT}/${file}`}
      download
      className="inline-flex h-10 items-center text-[13px] text-soft underline decoration-line-strong underline-offset-4 transition-colors hover:text-foreground hover:decoration-foreground sm:h-auto"
    >
      {children}
    </a>
  );
}

function Dont({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <figure className="flex flex-col">
      <div className="gl-tile relative grid h-32 place-items-center overflow-hidden">
        {children}
        <svg className="pointer-events-none absolute inset-0 h-full w-full text-danger/70" preserveAspectRatio="none" viewBox="0 0 100 100" aria-hidden>
          <path d="M8 92L92 8" stroke="currentColor" strokeWidth="0.8" vectorEffect="non-scaling-stroke" />
        </svg>
      </div>
      <figcaption className="mt-2.5 text-[13px] text-soft">
        <span className="text-danger">Don&apos;t</span> {label}
      </figcaption>
    </figure>
  );
}

/** A swatch as a paint chip: the colour first, then its name and value. */
function Chip({ c }: { c: Swatch }) {
  return (
    <div className="flex min-w-0 flex-col">
      <div
        className="h-32 rounded-[16px] shadow-[inset_0_0_0_1px_var(--line)] sm:h-40"
        style={{ background: c.hex }}
      />
      <div className="mt-3 flex items-baseline justify-between gap-2">
        <p className="truncate text-[15px]">{c.name}</p>
        <CopyValue value={c.hex} className="text-[12.5px] text-soft" />
      </div>
      <p className="mt-0.5 text-[12.5px] leading-snug text-mute">{c.role}</p>
      <p className="tnum mt-1 text-[11.5px] text-faint">RGB {c.rgb}</p>
    </div>
  );
}

/** The shape of a size, drawn to scale inside a 40 box. */
function Ratio({ w, h, circle }: { w: number; h: number; circle?: boolean }) {
  const k = 40 / Math.max(w, h);
  return (
    <span className="grid h-10 w-10 shrink-0 place-items-center" aria-hidden>
      <span
        className={`block border border-foreground/60 bg-foreground/[0.06] ${circle ? "rounded-full" : "rounded-[3px]"}`}
        style={{ width: Math.round(w * k), height: Math.round(h * k) }}
      />
    </span>
  );
}

function SpecList({ specs }: { specs: Spec[] }) {
  return (
    <ul className="divide-y divide-line border-y border-line">
      {specs.map((s) => (
        <li key={`${s.name}-${s.w}`} className="grid grid-cols-[40px_1fr] items-start gap-x-4 py-4">
          <Ratio w={s.w} h={s.h} circle={s.circle} />
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <p className="text-[15px]">{s.name}</p>
              <p className="tnum text-[14px]">
                {s.w} × {s.h} <span className="text-mute">· {s.ratio}</span>
              </p>
            </div>
            <p className="mt-1 text-[13px] leading-relaxed text-mute">{s.note}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

export default function BrandPage() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <Header />

      <main>
        {/* hero: the mark at page scale, its window holding the live field */}
        <section className="relative overflow-hidden">
          <div className="mx-auto grid max-w-[1400px] items-center gap-12 px-6 pb-16 pt-10 sm:px-7 lg:min-h-[calc(100svh-64px)] lg:grid-cols-[1fr_minmax(0,0.92fr)] lg:gap-10 lg:pb-20 lg:pt-6">
            <div className="order-2 lg:order-1 lg:pl-5">
              <h1 className="text-[clamp(36px,5vw,72px)] font-light leading-[1] tracking-[-0.032em] [text-wrap:balance]">
                Ink, paper and one sealed window.
              </h1>
              <p className="mt-7 max-w-[40ch] text-[17px] leading-relaxed text-soft">
                How Gloam looks, sounds and shows up. For anything with our name on it.
              </p>
              <div className="mt-9 flex flex-wrap items-center gap-x-5 gap-y-3">
                <a href={`${KIT}/gloam-brand-kit.zip`} download className="btn btn-ink btn-lg">
                  Download the brand kit
                </a>
                <span className="tnum text-[13px] text-mute">57 files, about 10 MB</span>
              </div>
            </div>
            <div className="order-1 flex justify-center lg:order-2 lg:justify-end">
              <HeroMark className="w-[min(78vw,420px)] sm:w-[min(62vw,480px)] lg:w-[min(40vw,600px,calc(100svh-200px))]" />
            </div>
          </div>
        </section>

        <BrandIndex sections={SECTIONS} />

        <div className="mx-auto flex max-w-[1240px] flex-col gap-32 px-6 pb-10 pt-16 sm:gap-40 sm:pt-24">
          {/* logo */}
          <Section
            id="logo"
            title="Logo"
            lede="An ink tile with a window sealed into its corner: a balance only its owner can look into. Pair it with the wordmark in Aeonik Medium. Never redraw either."
          >
            <div className="grid gap-3 lg:grid-cols-[1.15fr_1fr]">
              <figure className="gl-tile flex flex-col justify-between p-6 sm:p-10">
                <MarkConstruction className="mx-auto max-w-[440px]" />
                <figcaption className="mt-6 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 text-[13px] text-mute">
                  <span className="text-foreground">Built on a 32 unit tile</span>
                  <span>Clear space of one window (w) on every side</span>
                </figcaption>
              </figure>
              <div className="grid gap-3">
                <figure className="gl-tile flex flex-col overflow-hidden">
                  <div className="theme-light grid min-h-[180px] flex-1 place-items-center bg-[#FFFFFF] shadow-[inset_0_0_0_1px_var(--line)] [border-radius:18px_18px_0_0]">
                    <Image src={`${KIT}/gloam-wordmark.svg`} alt="Gloam wordmark in ink" width={234} height={64} className="h-14 w-auto" unoptimized />
                  </div>
                  <figcaption className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                    <span className="text-[14px]">On paper</span>
                    <span className="flex gap-4">
                      <Download file="gloam-wordmark.svg">SVG</Download>
                      <Download file="gloam-wordmark-ink@4x.png">PNG</Download>
                    </span>
                  </figcaption>
                </figure>
                <figure className="gl-tile flex flex-col overflow-hidden">
                  <div className="grid min-h-[180px] flex-1 place-items-center bg-[#0B0C0E] [border-radius:18px_18px_0_0]">
                    <Image src={`${KIT}/gloam-wordmark-white.svg`} alt="Gloam wordmark in white" width={234} height={64} className="h-14 w-auto" unoptimized />
                  </div>
                  <figcaption className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                    <span className="text-[14px]">On ink</span>
                    <span className="flex gap-4">
                      <Download file="gloam-wordmark-white.svg">SVG</Download>
                      <Download file="gloam-wordmark-white@4x.png">PNG</Download>
                    </span>
                  </figcaption>
                </figure>
              </div>
            </div>

            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <figure className="gl-tile flex flex-col overflow-hidden">
                <div className="theme-light grid h-40 place-items-center bg-[#FFFFFF] shadow-[inset_0_0_0_1px_var(--line)] [border-radius:18px_18px_0_0]">
                  <Image src={`${KIT}/gloam-mark.svg`} alt="Gloam mark in ink" width={72} height={72} unoptimized />
                </div>
                <figcaption className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                  <span className="text-[14px]">Mark</span>
                  <span className="flex gap-4">
                    <Download file="gloam-mark.svg">SVG</Download>
                    <Download file="gloam-mark-1024.png">PNG</Download>
                  </span>
                </figcaption>
              </figure>
              <figure className="gl-tile flex flex-col overflow-hidden">
                <div className="grid h-40 place-items-center bg-[#0B0C0E] [border-radius:18px_18px_0_0]">
                  <Image src={`${KIT}/gloam-mark-white.svg`} alt="Gloam mark in white" width={72} height={72} unoptimized />
                </div>
                <figcaption className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                  <span className="text-[14px]">Reversed</span>
                  <span className="flex gap-4">
                    <Download file="gloam-mark-white.svg">SVG</Download>
                    <Download file="gloam-mark-white-1024.png">PNG</Download>
                  </span>
                </figcaption>
              </figure>
              <figure className="gl-tile flex flex-col overflow-hidden">
                <div className="flex h-40 items-end justify-center gap-8 pb-8">
                  <span className="flex flex-col items-center gap-2.5">
                    <Mark size={16} />
                    <span className="tnum text-[12px] text-mute">16 px</span>
                  </span>
                  <span className="flex flex-col items-center gap-2.5">
                    <Image src={`${KIT}/gloam-wordmark.svg`} alt="" width={88} height={24} className="h-6 w-auto dark:invert" unoptimized />
                    <span className="tnum text-[12px] text-mute">88 px wide</span>
                  </span>
                </div>
                <figcaption className="px-5 py-3 text-[14px]">
                  Smallest sizes. Below them, use the mark alone.
                </figcaption>
              </figure>
            </div>

            <div className="mt-10 grid grid-cols-2 gap-x-3 gap-y-6 lg:grid-cols-4">
              <Dont label="recolour the mark">
                <svg width="56" height="56" viewBox="0 0 32 32" aria-hidden>
                  <rect width="32" height="32" rx="9" fill="#2E7D53" />
                  <rect x="15" y="4" width="12" height="12" rx="3.5" fill="#fff" />
                </svg>
              </Dont>
              <Dont label="stretch or squash it">
                <svg width="88" height="46" viewBox="0 0 32 32" preserveAspectRatio="none" className="text-foreground" aria-hidden>
                  <rect width="32" height="32" rx="9" fill="currentColor" />
                  <rect x="15" y="4" width="12" height="12" rx="3.5" fill="var(--surface)" />
                </svg>
              </Dont>
              <Dont label="add glows or shadows">
                <svg width="56" height="56" viewBox="0 0 32 32" className="text-foreground drop-shadow-[0_6px_14px_rgba(46,125,83,0.9)]" aria-hidden>
                  <rect width="32" height="32" rx="9" fill="currentColor" />
                  <rect x="15" y="4" width="12" height="12" rx="3.5" fill="var(--surface)" />
                </svg>
              </Dont>
              <Dont label="rotate or move the window">
                <svg width="56" height="56" viewBox="0 0 32 32" className="rotate-12 text-foreground" aria-hidden>
                  <rect width="32" height="32" rx="9" fill="currentColor" />
                  <rect x="4" y="15" width="12" height="12" rx="3.5" fill="var(--surface)" />
                </svg>
              </Dont>
            </div>
          </Section>

          {/* colour */}
          <Section
            id="colour"
            title="Colour"
            lede="Ink and paper do the work. Greys lean a degree cool. One tint of green marks what is private, sealed, verified or paid, and nothing else."
          >
            <div
              className="flex h-20 overflow-hidden rounded-[18px] shadow-[inset_0_0_0_1px_var(--line)] sm:h-28"
              role="img"
              aria-label="Colour proportions: paper 60, graphite 25, ink 10, green 5"
            >
              <div className="flex w-[60%] items-end bg-[#FFFFFF] p-3 text-[12px] text-[#5F636A] shadow-[inset_0_0_0_1px_var(--line)] [border-radius:18px_0_0_18px] sm:p-4">Paper 60</div>
              <div className="flex w-[25%] items-end bg-[#F3F4F5] p-3 text-[12px] text-[#5F636A] sm:p-4">Graphite 25</div>
              <div className="flex w-[10%] items-end bg-[#0B0C0E] p-3 text-[12px] text-white/70 sm:p-4">Ink 10</div>
              <div className="w-[5%] bg-[#2E7D53]" />
            </div>
            <p className="mt-3 text-[13px] text-mute">
              The share of any screen. Green stays at five percent or under: a dot, a badge, a glint, never a fill.
            </p>

            <p className="mt-14 text-[14px] text-mute">Neutrals</p>
            <div className="mt-4 grid grid-cols-2 gap-x-3 gap-y-8 sm:grid-cols-3 lg:grid-cols-6">
              {NEUTRALS.map((c) => (
                <Chip key={c.name} c={c} />
              ))}
            </div>
            <p className="mt-12 text-[14px] text-mute">The signal</p>
            <div className="mt-4 grid grid-cols-2 gap-x-3 gap-y-8 sm:grid-cols-3 lg:grid-cols-6">
              {SIGNAL.map((c) => (
                <Chip key={c.name} c={c} />
              ))}
            </div>

            <div className="mt-14 grid gap-10 border-t border-line pt-8 md:grid-cols-2">
              <div>
                <p className="text-[15px]">Do</p>
                <ul className="mt-3 space-y-2 text-[14px] leading-relaxed text-mute">
                  <li>Use green for a sealed dot, a Private badge, a paid check.</li>
                  <li>Let one ink button be the loudest thing on screen.</li>
                  <li>Design light and dark as equals. Both ship.</li>
                </ul>
              </div>
              <div>
                <p className="text-[15px] text-danger">Don&apos;t</p>
                <ul className="mt-3 space-y-2 text-[14px] leading-relaxed text-mute">
                  <li>Make buttons, backgrounds or headlines green.</li>
                  <li>Add blue, purple or yellow accents.</li>
                  <li>Use a pure grey like #808080. Ours lean cool.</li>
                </ul>
              </div>
            </div>
          </Section>

          {/* type */}
          <Section
            id="type"
            title="Type"
            lede="One family, Aeonik, in three weights. Large type is light and quiet. Emphasis comes from size and space, not weight."
          >
            <div className="grid gap-3 lg:grid-cols-[1fr_1.5fr]">
              <div className="gl-tile flex flex-col justify-between overflow-hidden p-8">
                <p className="text-[clamp(120px,14vw,190px)] font-light leading-[0.85] tracking-[-0.05em]">Aa</p>
                <div className="mt-10 space-y-2 text-[14px]">
                  <p className="flex justify-between border-t border-line pt-2"><span className="font-light">Light 300</span><span className="text-mute">Display, money</span></p>
                  <p className="flex justify-between border-t border-line pt-2"><span>Regular 400</span><span className="text-mute">Body</span></p>
                  <p className="flex justify-between border-t border-line pt-2"><span className="font-medium">Medium 500</span><span className="text-mute">Labels, buttons</span></p>
                </div>
              </div>
              <div className="divide-y divide-line border-y border-line">
                {SCALE.map((s) => (
                  <div key={s.name} className="grid gap-2 py-5 sm:grid-cols-[160px_1fr] sm:items-baseline">
                    <div>
                      <p className="text-[13px]">{s.name}</p>
                      <p className="tnum text-[12px] text-mute">{s.spec}</p>
                    </div>
                    <p className={`${s.cls} min-w-0 pb-[0.12em] [overflow-wrap:anywhere]`}>{s.sample}</p>
                  </div>
                ))}
              </div>
            </div>
            <dl className="mt-12 grid gap-8 sm:grid-cols-3">
              {[
                ["Sentence case", "Headlines and buttons read like sentences. No Title Case, no capitals for effect."],
                ["Money stays light", "Balances are the largest thing on screen and the lightest weight, in tabular figures."],
                ["No monospace", "Addresses, hashes and code use Aeonik too. Tabular figures keep them aligned."],
              ].map(([t, b]) => (
                <div key={t} className="border-t border-foreground/80 pt-4">
                  <dt className="text-[15px]">{t}</dt>
                  <dd className="mt-1.5 text-[14px] leading-relaxed text-mute">{b}</dd>
                </div>
              ))}
            </dl>
          </Section>

          {/* field and etching */}
          <Section
            id="atmosphere"
            title="Field and etching"
            lede="Two devices carry the mood. The field is a luminous haze inside a rounded panel. The etching is a copperplate courier carrying something sealed across open ground."
          >
            <div className="grid gap-3 md:grid-cols-2">
              <div className="theme-light gl-panel flex h-64 items-end bg-background p-5 text-foreground sm:h-80">
                <SealedField />
                <span className="gl-glass px-3 py-1.5 text-[12.5px]">Silver, by day</span>
              </div>
              <div className="theme-dark gl-panel flex h-64 items-end bg-background p-5 text-foreground sm:h-80">
                <SealedField />
                <span className="gl-glass px-3 py-1.5 text-[12.5px]">Graphite, by night</span>
              </div>
            </div>
            <p className="mt-3 text-[13px] text-mute">
              One field per view, with one green glint low in the corner. Never a full page background, never behind body text.
            </p>

            <figure className="gl-panel mt-14 bg-black">
              <Image
                src="/brand/kit/gloam-courier-etching.png"
                alt="The courier: an engraved desert at dusk with a lone rider carrying a sealed letter"
                width={2048}
                height={768}
                className="h-auto w-full"
                sizes="(max-width: 1240px) 100vw, 1240px"
              />
            </figure>
            <figure className="theme-light gl-panel mt-3 border border-line bg-background">
              <Image
                src={`${KIT}/illustration/gloam-courier-etching-paper.png`}
                alt="The courier etching reversed: ink lines on a paper sky"
                width={2048}
                height={768}
                className="h-auto w-full"
                sizes="(max-width: 1240px) 100vw, 1240px"
              />
            </figure>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <p className="max-w-[60ch] text-[13px] text-mute">
                Two tones only, one small figure. Ink for dark grounds, paper for light ones. Footers, banners and decks, never inside the product.
              </p>
              <span className="flex flex-wrap gap-1.5">
                <KitPill href={`${KIT}/gloam-courier-etching.png`}>Ink PNG</KitPill>
                <KitPill href={`${KIT}/illustration/gloam-courier-etching-paper.png`}>Paper PNG</KitPill>
              </span>
            </div>
          </Section>

          {/* voice */}
          <Section
            id="voice"
            title="Voice"
            lede="Plain, specific, calm. We say what happens to the money in words a payroll manager would use."
          >
            <div className="grid gap-x-10 gap-y-10 md:grid-cols-3">
              {[
                ["Plain", "Name things by what people recognise.", "Pay your team privately."],
                ["Specific", "Real numbers, real limits, real names.", "A private payment settles in about 8 seconds."],
                ["Calm", "No hype, no exclamation marks, no emoji.", "Nobody, including us, can move your money."],
              ].map(([t, b, ex]) => (
                <div key={t} className="flex flex-col border-t border-foreground/80 pt-4">
                  <p className="text-[15px]">{t}</p>
                  <p className="mt-1.5 text-[14px] leading-relaxed text-mute">{b}</p>
                  <p className="mt-6 text-[clamp(22px,2.2vw,28px)] font-light leading-[1.2] tracking-[-0.015em]">&ldquo;{ex}&rdquo;</p>
                </div>
              ))}
            </div>
            <div className="mt-14 overflow-hidden rounded-[18px] border border-line">
              <div className="grid grid-cols-2 gap-4 bg-surface px-5 py-3">
                <p className="t-label text-foreground">We say</p>
                <p className="t-label">Instead of</p>
              </div>
              <ul className="divide-y divide-line">
                {WORDS.map(([say, not]) => (
                  <li key={say} className="grid grid-cols-2 gap-4 px-5 py-3.5 text-[14.5px]">
                    <span className="flex items-center gap-2">
                      <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-sealed" />
                      {say}
                    </span>
                    <span className="text-mute line-through decoration-line-strong">{not}</span>
                  </li>
                ))}
              </ul>
            </div>
            <p className="mt-4 text-[13px] text-mute">No em dashes. Use a comma, a colon or a full stop.</p>
          </Section>

          {/* interface */}
          <Section
            id="interface"
            title="Interface"
            lede="The product follows the same rules, so the app and the site feel like one object."
          >
            <div className="grid gap-3 lg:grid-cols-[1.1fr_1fr]">
              <div className="gl-panel flex items-center justify-center bg-surface p-6 sm:p-10">
                <SealedField tone="soft" />
                <div className="relative w-full max-w-[400px] rounded-[18px] border border-line bg-panel p-5 shadow-pop">
                  <div className="flex items-center justify-between">
                    <p className="text-[13px] text-mute">Private balance</p>
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-sealed-soft px-2.5 py-1 text-[12px] font-medium text-sealed">
                      <span className="h-1.5 w-1.5 rounded-full bg-sealed" /> Only you
                    </span>
                  </div>
                  <p className="tnum mt-3 text-[40px] font-light leading-none tracking-[-0.02em]">
                    12,480 <span className="text-[18px] text-mute">USDG</span>
                  </p>
                  <div className="mt-5 flex items-center justify-between rounded-xl bg-surface px-4 py-3 text-[13px]">
                    <span className="text-mute">The public sees</span>
                    <SealDots n={7} className="text-foreground/60" />
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-2">
                    <span className="btn btn-ink btn-block">Send privately</span>
                    <span className="btn btn-ghost btn-block">Cash out</span>
                  </div>
                </div>
              </div>
              <ul className="divide-y divide-line border-y border-line">
                {[
                  ["One primary action", "A single ink pill per screen. Everything else is a ghost or a quiet link."],
                  ["Hidden amounts are dots", "A short row of dots, never black bars or blur. It reads as sealed, not broken."],
                  ["Sealed is a green dot and a word", "Private, sealed, verified, paid. Always with a label."],
                  ["Cards float on soft ground", "White cards on soft grey by day, graphite on night by night."],
                  ["Two decimals", "Amounts show two places, cut down, never rounded up."],
                ].map(([t, b]) => (
                  <li key={t} className="py-5">
                    <p className="text-[15px]">{t}</p>
                    <p className="mt-1 text-[14px] leading-relaxed text-mute">{b}</p>
                  </li>
                ))}
              </ul>
            </div>
          </Section>
        </div>

        {/* socials: an island on its own ground */}
        <div className="mx-auto max-w-[1400px] px-3 sm:px-7">
          <div className="rounded-[32px] bg-surface px-4 py-16 sm:px-10 sm:py-24 lg:px-14">
            <div className="mx-auto max-w-[1240px] lg:px-2">
              <Section
                id="socials"
                title="Socials"
                lede="Every size we post at, the safe zones for each, and the files. Headers and posts come in light and dark."
              >
                <div className="grid gap-10 lg:grid-cols-[minmax(0,1.08fr)_minmax(0,1fr)] lg:gap-14">
                  <XProfilePreview />
                  <div>
                    <SubHead title="On X" />
                    <div className="mt-4">
                      <SpecList specs={X_SPECS} />
                    </div>
                  </div>
                </div>

                <div className="mt-16 grid gap-3 md:grid-cols-2">
                  <AssetFigure
                    title="X header, field"
                    meta="1500 × 500"
                    light={`${S}/gloam-x-header-light.png`}
                    dark={`${S}/gloam-x-header-dark.png`}
                    alt="Gloam X header: the field with the line Private money on public chains"
                    width={1500}
                    height={500}
                    sizes="(max-width: 768px) 100vw, 610px"
                    files={pair(`${S}/gloam-x-header`)}
                    className="bg-panel"
                  />
                  <AssetFigure
                    title="X header, etching"
                    meta="1500 × 500"
                    light={`${KIT}/gloam-x-banner.png`}
                    alt="Gloam X header: the courier etching on ink"
                    width={1500}
                    height={500}
                    sizes="(max-width: 768px) 100vw, 610px"
                    files={[{ label: "PNG", href: `${KIT}/gloam-x-banner.png` }]}
                    className="bg-panel"
                  />
                </div>
                <div className="mt-3 grid gap-3 md:grid-cols-2">
                  <AssetFigure
                    title="Announcement"
                    meta="1200 × 675"
                    light={`${S}/gloam-post-payroll-live-1200x675-light.png`}
                    dark={`${S}/gloam-post-payroll-live-1200x675-dark.png`}
                    alt="Post reading Private payroll is live, with a payroll card on the field"
                    width={1200}
                    height={675}
                    sizes="(max-width: 768px) 100vw, 610px"
                    files={pair(`${S}/gloam-post-payroll-live-1200x675`)}
                    className="bg-panel"
                  />
                  <AssetFigure
                    title="Positioning"
                    meta="1200 × 675"
                    light={`${S}/gloam-post-private-money-1200x675-light.png`}
                    dark={`${S}/gloam-post-private-money-1200x675-dark.png`}
                    alt="Post reading Private money on public chains, with a private balance card on the field"
                    width={1200}
                    height={675}
                    sizes="(max-width: 768px) 100vw, 610px"
                    files={pair(`${S}/gloam-post-private-money-1200x675`)}
                    className="bg-panel"
                  />
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-3">
                  <AssetFigure
                    title="Announcement, tall"
                    meta="1080 × 1350"
                    light={`${S}/gloam-post-payroll-live-1080x1350-light.png`}
                    dark={`${S}/gloam-post-payroll-live-1080x1350-dark.png`}
                    alt="Tall post reading Private payroll is live"
                    width={1080}
                    height={1350}
                    sizes="(max-width: 640px) 100vw, 400px"
                    files={pair(`${S}/gloam-post-payroll-live-1080x1350`)}
                    className="bg-panel"
                  />
                  <AssetFigure
                    title="Positioning, tall"
                    meta="1080 × 1350"
                    light={`${S}/gloam-post-private-money-1080x1350-light.png`}
                    dark={`${S}/gloam-post-private-money-1080x1350-dark.png`}
                    alt="Tall post reading Private money on public chains"
                    width={1080}
                    height={1350}
                    sizes="(max-width: 640px) 100vw, 400px"
                    files={pair(`${S}/gloam-post-private-money-1080x1350`)}
                    className="bg-panel"
                  />
                  <AssetFigure
                    title="Post template"
                    meta="Editable SVG, both sizes"
                    light={`${S}/gloam-post-template-1080x1350-light.png`}
                    dark={`${S}/gloam-post-template-1080x1350-dark.png`}
                    alt="Blank post template: the mark, a label, a two line headline and a footer line"
                    width={1080}
                    height={1350}
                    sizes="(max-width: 640px) 100vw, 400px"
                    files={posts("gloam-post-template", "svg")}
                    className="bg-panel"
                  />
                </div>

                <dl className="mt-14 grid gap-8 sm:grid-cols-3">
                  {[
                    ["One idea per post", "The mark, one short label and a headline of two lines at most. A product card can support it."],
                    ["No stats in the image", "Totals, volumes and prices go in the post text. Banners carry words, not numbers."],
                    ["Wide films only", "Films are 16:9 with a poster frame, on every platform."],
                  ].map(([t, b]) => (
                    <div key={t} className="border-t border-foreground/80 pt-4">
                      <dt className="text-[15px]">{t}</dt>
                      <dd className="mt-1.5 text-[14px] leading-relaxed text-mute">{b}</dd>
                    </div>
                  ))}
                </dl>

                <div className="mt-20 grid gap-10 lg:grid-cols-[minmax(0,1.08fr)_minmax(0,1fr)] lg:gap-14">
                  <figure className="flex flex-col">
                    <div className="overflow-hidden rounded-[20px] border border-line bg-panel">
                      <ThemedImage
                        light={`${S}/gloam-linkedin-banner-light.png`}
                        dark={`${S}/gloam-linkedin-banner-dark.png`}
                        alt="Gloam LinkedIn banner: the field with the line Private money on public chains"
                        width={1584}
                        height={396}
                        sizes="(max-width: 1024px) 100vw, 640px"
                      />
                    </div>
                    <figcaption className="mt-3 flex flex-wrap items-center justify-between gap-3">
                      <span className="tnum text-[13px] text-mute">LinkedIn banner, 1584 × 396</span>
                      <span className="flex flex-wrap gap-1.5">
                        {pair(`${S}/gloam-linkedin-banner`).map((f) => (
                          <KitPill key={f.href} href={f.href} onTile>
                            {f.label}
                          </KitPill>
                        ))}
                      </span>
                    </figcaption>
                  </figure>
                  <div>
                    <SubHead title="On LinkedIn">Posts use the X files as they are.</SubHead>
                    <div className="mt-4">
                      <SpecList specs={LINKEDIN_SPECS} />
                    </div>
                  </div>
                </div>

                <div className="mt-20 grid gap-10 lg:grid-cols-[minmax(0,1.08fr)_minmax(0,1fr)] lg:gap-14">
                  <figure className="flex flex-col">
                    <div className="overflow-hidden rounded-[20px] border border-line bg-panel">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src="/opengraph-image" alt="The gloam.trade link card" width={1200} height={630} className="block h-auto w-full" loading="lazy" />
                      <div className="border-t border-line px-4 py-3">
                        <p className="text-[13px] text-mute">gloam.trade</p>
                        <p className="text-[14px]">Gloam · Private money on public chains</p>
                      </div>
                    </div>
                  </figure>
                  <div>
                    <SubHead title="Link previews" />
                    <p className="mt-4 max-w-[46ch] text-[14px] leading-relaxed text-mute">
                      Every gloam.trade link unfurls with this card on X, Telegram, Slack and iMessage. It is made from the page, so there is nothing to upload.
                    </p>
                    <p className="tnum mt-4 text-[14px]">
                      1200 × 630 <span className="text-mute">· 1.91:1</span>
                    </p>
                  </div>
                </div>
              </Section>
            </div>
          </div>
        </div>

        <div className="mx-auto flex max-w-[1240px] flex-col gap-32 px-6 pb-10 pt-32 sm:gap-40 sm:pt-40">
          {/* slides, press, wallpapers, partners */}
          <Section
            id="kit"
            title="Slides and press"
            lede="Decks at 1920 × 1080, the real product at 2x, wallpapers, and the rules for standing next to another name."
          >
            <SubHead title="Presentation">One idea per slide, set large and light, with room around it.</SubHead>
            <AssetFigure
              className="mt-5"
              title="Cover"
              meta="1920 × 1080"
              light={`${P}/gloam-deck-cover-light.png`}
              dark={`${P}/gloam-deck-cover-dark.png`}
              alt="Deck cover: the field with the title Private money on public chains"
              width={1920}
              height={1080}
              sizes="(max-width: 1240px) 100vw, 1240px"
              files={pair(`${P}/gloam-deck-cover`)}
            />
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              <AssetFigure
                title="Section divider"
                meta="1920 × 1080"
                light={`${P}/gloam-deck-divider-light.png`}
                dark={`${P}/gloam-deck-divider-dark.png`}
                alt="Section divider slide titled How private payroll works"
                width={1920}
                height={1080}
                sizes="(max-width: 768px) 100vw, 610px"
                files={pair(`${P}/gloam-deck-divider`)}
              />
              <AssetFigure
                title="Closing"
                meta="1920 × 1080"
                light={`${P}/gloam-deck-closing-light.png`}
                dark={`${P}/gloam-deck-closing-dark.png`}
                alt="Closing slide with the courier etching and Gloam contact details"
                width={1920}
                height={1080}
                sizes="(max-width: 768px) 100vw, 610px"
                files={pair(`${P}/gloam-deck-closing`)}
              />
            </div>

            <div className="mt-20">
              <SubHead title="Press screenshots">The real product at 2x, framed on the field. No redrawn screens, no device mockups.</SubHead>
            </div>
            <div className="mt-5 grid gap-3 md:grid-cols-2">
              {PRESS.map((p) => (
                <AssetFigure
                  key={p.id}
                  title={p.title}
                  meta="3200 × 2160"
                  light={`${PR}/gloam-press-${p.id}-light.png`}
                  dark={`${PR}/gloam-press-${p.id}-dark.png`}
                  alt={p.alt}
                  width={3200}
                  height={2160}
                  sizes="(max-width: 768px) 100vw, 610px"
                  files={pair(`${PR}/gloam-press-${p.id}`)}
                />
              ))}
            </div>

            <div className="mt-20">
              <SubHead title="Wallpapers">The silver field for the desk, the courier for the dark.</SubHead>
            </div>
            <div className="mt-5 grid gap-3 md:grid-cols-2">
              {[
                {
                  title: "Silver field",
                  desktop: `${W}/gloam-wallpaper-desktop-field.jpg`,
                  phone: `${W}/gloam-wallpaper-phone-field.jpg`,
                  alt: "the silver field",
                },
                {
                  title: "Ink and etching",
                  desktop: `${W}/gloam-wallpaper-desktop-etching.jpg`,
                  phone: `${W}/gloam-wallpaper-phone-etching.jpg`,
                  alt: "the courier etching under a black sky",
                },
              ].map((w) => (
                <figure key={w.title} className="gl-tile flex flex-col overflow-hidden">
                  <div className="grid grid-cols-[3.47fr_1fr] items-end gap-3 border-b border-line p-3 sm:p-4">
                    <ThemedImage
                      light={w.desktop}
                      alt={`Desktop wallpaper, ${w.alt}`}
                      width={2880}
                      height={1800}
                      sizes="(max-width: 768px) 75vw, 460px"
                      className="rounded-[10px]"
                    />
                    <ThemedImage
                      light={w.phone}
                      alt={`Phone wallpaper, ${w.alt}`}
                      width={1179}
                      height={2556}
                      sizes="(max-width: 768px) 25vw, 140px"
                      className="rounded-[10px]"
                    />
                  </div>
                  <figcaption className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-5 py-4">
                    <span className="min-w-0">
                      <span className="block text-[14px]">{w.title}</span>
                      <span className="tnum mt-0.5 block text-[12.5px] text-mute">2880 × 1800 and 1179 × 2556</span>
                    </span>
                    <span className="flex flex-wrap gap-1.5">
                      <KitPill href={w.desktop} onTile>Desktop</KitPill>
                      <KitPill href={w.phone} onTile>Phone</KitPill>
                    </span>
                  </figcaption>
                </figure>
              ))}
            </div>

            <div className="mt-20">
              <SubHead title="Partners and email">Next to another name, both logos get equal room. Signatures stay just as quiet.</SubHead>
            </div>
            <div className="mt-5 grid gap-3 lg:grid-cols-[1.35fr_1fr]">
              <figure className="gl-tile flex flex-col overflow-hidden">
                <div className="grid flex-1 place-items-center border-b border-line px-5 py-12 sm:px-12 sm:py-16">
                  <LockupDiagram className="max-w-[560px]" />
                </div>
                <figcaption className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-5 py-4">
                  <span className="min-w-0">
                    <span className="block text-[14px]">Gloam × Partner</span>
                    <span className="mt-0.5 block max-w-[46ch] text-[12.5px] leading-relaxed text-mute">
                      One window (w) of clear space all round, two between each logo and the cross. Match the partner logo to our wordmark&apos;s height.
                    </span>
                  </span>
                  <span className="flex flex-wrap gap-1.5">
                    <KitPill href={`${KIT}/gloam-partner-lockup.svg`} onTile>Ink SVG</KitPill>
                    <KitPill href={`${KIT}/gloam-partner-lockup-white.svg`} onTile>White SVG</KitPill>
                    <KitPill href={`${KIT}/gloam-partner-lockup-guides.svg`} onTile>Guides</KitPill>
                  </span>
                </figcaption>
              </figure>
              <figure className="gl-tile flex flex-col overflow-hidden">
                <div className="grid flex-1 place-items-center border-b border-line p-3 sm:p-4">
                  <Image
                    src={`${KIT}/email/gloam-email-signature-preview.png`}
                    alt="Gloam email signature: the mark, a hairline, name, role, the line Private money on public chains, and links"
                    width={1440}
                    height={536}
                    sizes="(max-width: 1024px) 100vw, 500px"
                    className="h-auto w-full rounded-[10px]"
                  />
                </div>
                <figcaption className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-5 py-4">
                  <span className="min-w-0">
                    <span className="block text-[14px]">Email signature</span>
                    <span className="mt-0.5 block max-w-[40ch] text-[12.5px] leading-relaxed text-mute">
                      Open the HTML file, change the name and role, copy, paste into your mail app.
                    </span>
                  </span>
                  <span className="flex flex-wrap gap-1.5">
                    <KitPill href={`${KIT}/email/gloam-email-signature.html`} onTile>HTML</KitPill>
                    <KitPill href={`${KIT}/email/gloam-email-signature-preview.png`} onTile>PNG</KitPill>
                  </span>
                </figcaption>
              </figure>
            </div>
          </Section>

          {/* downloads */}
          <Section
            id="downloads"
            title="Downloads"
            lede="Everything in one archive, sorted into folders, or file by file."
          >
            <div className="grid gap-3 lg:grid-cols-[1fr_2fr]">
              <div className="theme-dark gl-panel flex flex-col justify-between border border-line bg-background p-8 text-foreground lg:sticky lg:top-36 lg:self-start">
                <Mark size={44} />
                <div className="mt-20">
                  <p className="text-[24px] font-light tracking-[-0.015em]">The Gloam brand kit</p>
                  <p className="mt-2 text-[14px] leading-relaxed text-mute">
                    Logos and the partner lockup, social headers and post templates, slides, wallpapers, press screenshots, the etching and an email signature.
                  </p>
                  <p className="tnum mt-4 text-[12.5px] text-faint">57 files in seven folders, about 10 MB</p>
                  <a href={`${KIT}/gloam-brand-kit.zip`} download className="btn btn-ink mt-6">
                    Download .zip
                  </a>
                  <a
                    href="https://x.com/gloamtrade"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="gl-arrowlink mt-6 flex w-fit items-center gap-1 text-[13px] text-mute hover:text-foreground"
                  >
                    Need something else? Ask on X <ArrowUpRight />
                  </a>
                </div>
              </div>
              <div className="gap-3 md:columns-2">
                {DOWNLOAD_GROUPS.map((g) => (
                  <div key={g.title} className="gl-card mb-3 break-inside-avoid overflow-hidden">
                    <p className="t-label border-b border-line bg-surface px-5 py-3 text-foreground">{g.title}</p>
                    <ul className="divide-y divide-line">
                      {g.items.map((it) => (
                        <li key={it.label} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-3.5">
                          <span className="min-w-0">
                            <span className="block text-[14.5px]">{it.label}</span>
                            {it.meta && <span className="tnum block text-[12.5px] text-mute">{it.meta}</span>}
                          </span>
                          <span className="flex flex-wrap gap-1.5">
                            {it.files.map((f) => (
                              <KitPill key={f.href} href={f.href}>
                                {f.label}
                              </KitPill>
                            ))}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </div>
          </Section>
        </div>
      </main>

      <Footer />
    </div>
  );
}
