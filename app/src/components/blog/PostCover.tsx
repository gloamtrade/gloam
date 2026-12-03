import type { PostCoverId } from "@/lib/posts";

/*
 * Post covers: one small figure drawn in text characters, with a lot of open
 * space around it. Monochrome; where a picture has a private thing, that thing
 * is green. Each figure is a function of position, rendered on the server into
 * lines of text, so the same markup is the full cover on a post and the
 * thumbnail in the lists: the type scales with the box (globals.css
 * .ascii-art). Nothing random: the same cover on every render.
 */

const RAMP = " .:-=+*#%@";
const COLS = 61;
const ROWS = 23;

/** One character cell: a density from 0 to 1 (or a set character), and whether it is the private thing. */
type Px = { v?: number; c?: string; s?: boolean } | null;
/**
 * x: columns from the centre. y: rows from the centre, doubled, since a
 * character is about twice as tall as it is wide, so circles come out round.
 */
type Shape = (x: number, y: number) => Px;
type Seg = { t: string; s: boolean };

function draw(shape: Shape): Seg[][] {
  const lines: Seg[][] = [];
  for (let r = 0; r < ROWS; r++) {
    const line: Seg[] = [];
    for (let c = 0; c < COLS; c++) {
      const p = shape(c - (COLS - 1) / 2, (r - (ROWS - 1) / 2) * 2);
      let ch = " ";
      if (p) {
        const v = Math.max(0, Math.min(1, p.v ?? 1));
        ch = p.c ?? RAMP[Math.round(v * (RAMP.length - 1))];
      }
      const s = !!p?.s && ch !== " ";
      const last = line[line.length - 1];
      if (last && last.s === s) last.t += ch;
      else line.push({ t: ch, s });
    }
    lines.push(line);
  }
  return lines;
}

/** A fixed pseudo-random number in [0, 1) for a cell, so edges can thin out the same way every time. */
function grain(x: number, y: number): number {
  let h = (Math.imul(Math.round(x * 7) | 0, 374761393) + Math.imul(Math.round(y * 13) | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const len = (x: number, y: number) => Math.hypot(x, y);

/* ---------- Post-quantum: a lit sphere, and the sealed note on its orbit, untouched ---------- */

const LIGHT = (() => {
  const v = [-0.55, -0.62, 0.56];
  const n = Math.hypot(...v);
  return v.map((a) => a / n);
})();
const TILT = { c: Math.cos(-0.2), s: Math.sin(-0.2) };
const ORBIT = { a: 29, b: 7 };
const SPHERE = 15;
/** Where the sealed note sits on the orbit: on the near side, clear of the sphere. */
const NOTE = (() => {
  const t = 0.2 * Math.PI;
  const x = ORBIT.a * Math.cos(t);
  const y = ORBIT.b * Math.sin(t);
  return { x: Math.round(x * TILT.c - y * TILT.s), y: x * TILT.s + y * TILT.c };
})();

const quantum: Shape = (x, y) => {
  const xr = x * TILT.c + y * TILT.s;
  const yr = -x * TILT.s + y * TILT.c;
  const onOrbit = Math.abs(Math.hypot(xr / ORBIT.a, yr / ORBIT.b) - 1) < 0.07;
  if (x === NOTE.x && y === Math.round(NOTE.y / 2) * 2) return { c: "@", s: true };
  if (onOrbit && yr > 0 && Math.abs(x - NOTE.x) <= 4) return { c: ".", s: true };
  if (x * x + y * y < SPHERE * SPHERE) {
    if (onOrbit && yr > 0) return { c: "." };
    const z = Math.sqrt(SPHERE * SPHERE - x * x - y * y);
    const lum = (x * LIGHT[0] + y * LIGHT[1] + z * LIGHT[2]) / SPHERE;
    return lum > 0.04 ? { v: 0.08 + lum * 0.78 } : null;
  }
  return onOrbit ? { c: "." } : null;
};

/* ---------- Solana: privacy rings, the private balance in the middle ---------- */

const solana: Shape = (x, y) => {
  const d = len(x, y);
  if (d < 2.6) return { c: "@", s: true };
  for (const [R, c, keep] of [
    [7, "o", 1],
    [14, ":", 1],
    [21, ".", 0.7],
  ] as const) {
    if (Math.abs(d - R) < 1) return grain(x, y) < keep ? { c } : null;
  }
  return null;
};

/* ---------- Starknet: a four-point star, sealed at the centre, in an empty sky ---------- */

const starknet: Shape = (x, y) => {
  const R = 22;
  const a = Math.cbrt(x * x) + Math.cbrt(y * y);
  const v = 1 - a / Math.cbrt(R * R);
  if (len(x, y) < 2.2) return { c: "@", s: true };
  if (v > 0) return { v: 0.15 + v * 1.1 };
  return grain(x, y) > 0.992 ? { c: "." } : null;
};

/* ---------- Build: your app on the SDK on private money ---------- */

const SLABS = [
  { y: -10, w: 10, s: false },
  { y: -2, w: 17, s: false },
  { y: 6, w: 24, s: true },
];

const build: Shape = (x, y) => {
  for (const b of SLABS) {
    if (Math.abs(x) > b.w) continue;
    if (y === b.y) return { c: "_", s: b.s };
    if (y === b.y + 2) return { c: Math.abs(x) === b.w ? "|" : b.s ? "#" : "=", s: b.s };
    if (y === b.y + 4) return { c: Math.abs(x) === b.w ? "'" : "-", s: b.s };
  }
  return null;
};

/* ---------- ACP: two agents, the job between them in the open, the money sealed ---------- */

const acp: Shape = (x, y) => {
  for (const cx of [-22, 22]) {
    const d = len(x - cx, y);
    if (d < 1.5) return { c: "@" };
    if (Math.abs(d - 4.5) < 0.9) return { c: "o" };
  }
  if (Math.abs(x) + Math.abs(y) / 2 < 2.6) return { c: Math.abs(x) < 1 ? "#" : x < 0 ? "<" : ">", s: true };
  if (y === 0 && Math.abs(x) < 17 && x % 2 === 0) return { c: "-" };
  return null;
};

/* ---------- Agent payments: payments come to a check, and go on private ---------- */

const agents: Shape = (x, y) => {
  if (x === 0 && Math.abs(y) <= 14) return { c: "|" };
  for (const lane of [-8, 0, 8]) {
    if (y !== lane) continue;
    if (x % 3 !== 0 || Math.abs(x) > 27) return null;
    if (x > 0) return { c: "o", s: true };
    return grain(x, y) < 1 - Math.abs(x) / 34 ? { c: "." } : null;
  }
  return null;
};

/* ---------- Mainnet: first light over the horizon ---------- */

const mainnet: Shape = (x, y) => {
  const H = 8;
  if (y === H) return Math.abs(x) < 29 && grain(x, y) < 1 - (Math.abs(x) / 30) ** 3 ? { c: "_" } : null;
  if (y < H) {
    const d = len(x, y - H);
    if (d > 17) return null;
    const row = (H - y) / 2;
    if (row <= 4 && row % 2 === 0) return null;
    return { v: 0.55 + (1 - d / 17) * 0.45 };
  }
  const row = (y - H) / 2;
  const w = 15 - row * 4;
  return Math.abs(x) < w && x % 2 === 0 ? { c: row === 1 ? "-" : "." } : null;
};

/* ---------- No operator: an eye that is closed ---------- */

const EYE = [
  ".                                         .",
  " '.                                     .'",
  "   '-.                               .-'",
  "      '-._                       _.-'",
  "          '--.._           _..--'",
  "            /   '''-----'''   \\",
  "                  /  |  \\",
];

const operator: Shape = (x, y) => {
  const ch = EYE[y / 2 + 3]?.[x + 21];
  return ch && ch !== " " ? { c: ch } : null;
};

/* ---------- Tempo: a steady wave, one payment on it sealed ---------- */

const PERIOD = 34;

const tempo: Shape = (x, y) => {
  if (Math.abs(x) > 28) return null;
  const f = 3.6 * Math.sin((2 * Math.PI * x) / PERIOD);
  const row = Math.round(f);
  if (y / 2 !== row) return null;
  if (x === Math.round(-PERIOD / 4)) return { c: "@", s: true };
  const pos = f - (row - 0.5);
  return { c: pos < 0.34 ? "'" : pos < 0.67 ? "-" : "." };
};

const SHAPES: Record<PostCoverId, Shape> = {
  quantum,
  solana,
  starknet,
  build,
  acp,
  agents,
  mainnet,
  operator,
  tempo,
};

/** Every cover, drawn once when the module loads. */
const ART = Object.fromEntries(
  (Object.keys(SHAPES) as PostCoverId[]).map((id) => [id, draw(SHAPES[id])]),
) as Record<PostCoverId, Seg[][]>;

/**
 * size "figure": the full cover at the top of a post. "feature": the same in a
 * fixed shape, for the latest post on /research. "thumb": the same for the
 * rows. The figure is decoration: the post's title says what it is.
 */
export function PostCover({
  id,
  size = "figure",
  className = "",
}: {
  id: PostCoverId;
  size?: "figure" | "feature" | "thumb";
  className?: string;
}) {
  const box =
    size === "thumb" ? "post-thumb" : size === "feature" ? "post-feature" : "min-h-[340px] sm:min-h-[480px]";
  return (
    <div aria-hidden className={`ascii-cover gl-panel ${box} ${className}`}>
      <pre className="ascii-art">
        {ART[id].map((line, i) => (
          <span key={i} className="block">
            {line.map((seg, j) => (
              <span key={j} className={seg.s ? "text-sealed" : undefined}>
                {seg.t}
              </span>
            ))}
          </span>
        ))}
      </pre>
    </div>
  );
}
