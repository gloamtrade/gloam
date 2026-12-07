import { NextResponse } from "next/server";
import { clientIp, hitRateLimit } from "@/lib/mcpRemote/rateLimit";
import { MONTRA_API, MONTRA_LAUNCHER_ADDRESS, MONTRA_NATIVE, montraRowsFrom } from "@/lib/montra";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
/** Montra's own limits are 2 MB an image, 20 images and 30 documents an hour per connection. */
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const IMAGES_PER_HOUR = 6;
const DOCS_PER_HOUR = 10;

/**
 * Montra for a private launch (lib/montra), through Gloam's server so Montra never
 * sees the launcher's own IP next to the token they are about to launch.
 *
 *   GET                      the HYPE launch menu: { rows, hypeUsd }
 *   POST ?kind=image         the launch's picture, raw bytes: { uri }
 *   POST ?kind=metadata      its document { name, symbol, description, image, website?, twitter?, telegram?, discord? }: { uri }
 *
 * Uploads are off until the launcher is live.
 */
export async function GET() {
  try {
    const res = await fetch(`${MONTRA_API}/api/config`, { cache: "no-store", signal: AbortSignal.timeout(8_000) });
    if (!res.ok) throw new Error(String(res.status));
    const config = (await res.json()) as { quotes?: { address?: string; usd?: unknown }[] };
    const hype = Array.isArray(config.quotes) ? config.quotes.find((q) => q?.address?.toLowerCase() === MONTRA_NATIVE) : undefined;
    const hypeUsd = typeof hype?.usd === "number" && Number.isFinite(hype.usd) ? hype.usd : null;
    return NextResponse.json(
      { rows: montraRowsFrom(config), hypeUsd },
      { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300" } }
    );
  } catch {
    return NextResponse.json({ error: "Montra's launch menu can't be read right now. Try again shortly." }, { status: 502, headers: NO_STORE });
  }
}

const said = (error: string, status: number) => NextResponse.json({ error }, { status, headers: NO_STORE });

async function forward(path: string, init: RequestInit): Promise<NextResponse> {
  let res: Response;
  try {
    res = await fetch(`${MONTRA_API}${path}`, { ...init, cache: "no-store", signal: AbortSignal.timeout(20_000) });
  } catch {
    return said("Montra didn't answer. Try again shortly.", 502);
  }
  const body = (await res.json().catch(() => null)) as { uri?: unknown; error?: unknown } | null;
  if (res.status === 429) return said("Montra is taking too many uploads right now. Try again in a few minutes.", 429);
  const uri = body?.uri;
  if (!res.ok || typeof uri !== "string" || uri.length > 300 || !/^(ipfs|https):\/\//.test(uri)) {
    return said(typeof body?.error === "string" ? body.error.slice(0, 200) : "Montra didn't take that upload.", 502);
  }
  return NextResponse.json({ uri }, { headers: NO_STORE });
}

const text = (v: unknown, most: number) => (typeof v === "string" && v.length <= most ? v.trim() : null);
const link = (v: unknown) => {
  if (v === undefined || v === "") return undefined;
  const s = text(v, 200);
  return s && /^https:\/\/[^\s]+$/.test(s) ? s : null;
};

export async function POST(req: Request) {
  if (!MONTRA_LAUNCHER_ADDRESS) return said("Private launches on Montra are not live yet.", 404);
  const kind = new URL(req.url).searchParams.get("kind");
  const ip = clientIp(req);

  if (kind === "image") {
    const rate = await hitRateLimit(ip, "montra-image", IMAGES_PER_HOUR, Date.now(), 3600);
    if (!rate.allowed) return said("Too many uploads from this device. Try again later.", 429);
    const type = (req.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!IMAGE_TYPES.has(type)) return said("Use a PNG, JPEG, WebP or GIF.", 400);
    const bytes = await req.arrayBuffer().catch(() => null);
    if (!bytes || bytes.byteLength === 0) return said("That image is empty.", 400);
    if (bytes.byteLength > MAX_IMAGE_BYTES) return said("Keep the image under 2 MB.", 413);
    return forward("/api/metadata/image", { method: "POST", headers: { "content-type": type }, body: bytes });
  }

  if (kind === "metadata") {
    const rate = await hitRateLimit(ip, "montra-metadata", DOCS_PER_HOUR, Date.now(), 3600);
    if (!rate.allowed) return said("Too many uploads from this device. Try again later.", 429);
    const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!b) return said("Invalid request.", 400);
    const name = text(b.name, 48);
    const symbol = text(b.symbol, 12);
    const description = text(b.description ?? "", 500);
    const image = b.image === undefined || b.image === "" ? undefined : text(b.image, 300);
    if (!name || !symbol || description === null) return said("Give it a name and a ticker.", 400);
    if (image === null || (image !== undefined && !/^(ipfs|https):\/\//.test(image))) return said("That image link isn't one Montra takes.", 400);
    const socials = { website: link(b.website), twitter: link(b.twitter), telegram: link(b.telegram), discord: link(b.discord) };
    if (Object.values(socials).some((v) => v === null)) return said("Links must start with https://", 400);
    const doc = Object.fromEntries(
      Object.entries({ name, symbol, description, image, ...socials }).filter(([, v]) => v !== undefined && v !== "")
    );
    return forward("/api/metadata", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(doc) });
  }

  return said("Unknown request.", 400);
}
