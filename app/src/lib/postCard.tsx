import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { ART } from "@/lib/asciiCovers";
import { C, Mark, loadAssets, size } from "@/lib/docsCard";
import { AUTHOR, findPost } from "@/lib/posts";

/**
 * The link preview card for a post: the same post as on /research, as a card.
 * Left, the mark and the kind, the title large, and the author with the date.
 * Right, the post's cover figure on its own surface, each character set in a
 * cell of its own so the figure keeps its shape in a proportional font.
 */

const PAD = 64;
const PANEL = { w: 492, h: size.height - PAD * 2 };
const TEXT_W = size.width - PAD * 2 - PANEL.w - 56;

let avatar: Promise<string> | undefined;
function loadAvatar() {
  avatar ??= readFile(join(process.cwd(), "public", AUTHOR.avatar)).then(
    (b) => `data:image/jpeg;base64,${b.toString("base64")}`,
  );
  return avatar;
}

/** The figure's characters, cropped to the part that is drawn, with each cell's place. */
function figure(id: keyof typeof ART) {
  const cells: { r: number; c: number; ch: string; s: boolean }[] = [];
  ART[id].forEach((line, r) => {
    let c = 0;
    for (const seg of line) {
      for (const ch of seg.t) {
        if (ch !== " ") cells.push({ r, c, ch, s: seg.s });
        c++;
      }
    }
  });
  const r0 = Math.min(...cells.map((x) => x.r));
  const r1 = Math.max(...cells.map((x) => x.r));
  const c0 = Math.min(...cells.map((x) => x.c));
  const c1 = Math.max(...cells.map((x) => x.c));
  return { cells, r0, c0, rows: r1 - r0 + 1, cols: c1 - c0 + 1 };
}

/** Title size: three lines at most in the text column. */
function titleSize(title: string): number {
  // Aeonik Light runs a little under half an em per character in mixed case.
  for (const px of [64, 60, 56, 52, 48]) {
    const perLine = Math.floor(TEXT_W / (px * 0.49));
    let lines = 1;
    let len = 0;
    for (const w of title.split(" ")) {
      if (len && len + 1 + w.length > perLine) {
        lines++;
        len = w.length;
      } else len += (len ? 1 : 0) + w.length;
    }
    if (lines <= 3) return px;
  }
  return 44;
}

export function postCardAlt(slug: string): string {
  const post = findPost(slug);
  return `Gloam ${post.kind.toLowerCase()}: ${post.title}`;
}

export async function postCard(slug: string) {
  const post = findPost(slug);
  const [{ light, medium }, face] = await Promise.all([loadAssets(), loadAvatar()]);
  const fig = figure(post.cover);
  // Cells twice as tall as wide, sized so the figure fills most of the panel.
  const cw = Math.min(12, (PANEL.w * 0.9) / fig.cols, (PANEL.h * 0.7) / (fig.rows * 2));
  const chH = cw * 2;
  const glyph = Math.round(cw * 1.6);

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          background: C.ink,
          backgroundImage: "radial-gradient(900px 420px at 0% 0%, #121417, #000000 70%)",
          fontFamily: "Aeonik",
          position: "relative",
        }}
      >
        <div
          style={{
            position: "absolute",
            left: PAD,
            top: PAD,
            bottom: PAD,
            width: TEXT_W,
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
          }}
        >
          <div style={{ display: "flex", alignItems: "center" }}>
            <Mark />
            <div style={{ marginLeft: 14, color: C.paper, fontSize: 30, fontWeight: 500, letterSpacing: "-0.015em", display: "flex" }}>
              Gloam
            </div>
            <div style={{ marginLeft: 18, width: 1, height: 26, background: C.line, display: "flex" }} />
            <div style={{ marginLeft: 18, color: C.mute, fontSize: 26, fontWeight: 300, display: "flex" }}>{post.kind}</div>
          </div>

          <div
            style={{
              display: "flex",
              fontSize: titleSize(post.title),
              lineHeight: 1.08,
              fontWeight: 300,
              letterSpacing: "-0.028em",
              color: C.paper,
              textWrap: "balance",
            }}
          >
            {post.title}
          </div>

          <div style={{ display: "flex", alignItems: "center" }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={face} alt="" width={48} height={48} style={{ borderRadius: 999, border: `1px solid ${C.line}` }} />
            <div style={{ marginLeft: 16, display: "flex", flexDirection: "column" }}>
              <div style={{ color: C.paper, fontSize: 24, fontWeight: 500, display: "flex" }}>{AUTHOR.name}</div>
              <div style={{ marginTop: 2, color: C.mute, fontSize: 22, fontWeight: 300, display: "flex" }}>
                {post.dateLabel}
              </div>
            </div>
          </div>
        </div>

        <div
          style={{
            position: "absolute",
            right: PAD,
            top: PAD,
            width: PANEL.w,
            height: PANEL.h,
            borderRadius: 28,
            background: C.surface,
            border: `1px solid ${C.line}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <div style={{ position: "relative", width: fig.cols * cw, height: fig.rows * chH, display: "flex" }}>
            {fig.cells.map((x) => (
              <div
                key={`${x.r}-${x.c}`}
                style={{
                  position: "absolute",
                  left: (x.c - fig.c0) * cw - cw,
                  top: (x.r - fig.r0) * chH,
                  width: cw * 3,
                  height: chH,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: glyph,
                  fontWeight: 500,
                  color: x.s ? C.tint : C.mute,
                }}
              >
                {x.ch}
              </div>
            ))}
          </div>
        </div>
      </div>
    ),
    {
      ...size,
      fonts: [
        { name: "Aeonik", data: light, weight: 300, style: "normal" },
        { name: "Aeonik", data: medium, weight: 500, style: "normal" },
      ],
    },
  );
}
