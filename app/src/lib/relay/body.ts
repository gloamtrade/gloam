/**
 * A relay request's body (POST /api/relay and /api/v1/relay): JSON, sent as it
 * is or gzipped (`Content-Encoding: gzip`). A private swap carries about 0.4 MB
 * of hex proofs, which gzip brings to about half; the SDK and the app gzip a
 * body that long (@gloamtrade/sdk postRelayBody) and send a short one as it is.
 *
 * One cap, RELAY_MAX_BODY, holds for the bytes received and for the bytes after
 * decompression. The body is read as it arrives and refused once the count
 * passes the cap (a declared Content-Length over it is refused before reading),
 * and decompression stops once its output passes the cap, so a small gzipped
 * body that would inflate to gigabytes (a zip bomb) costs no more than the cap.
 * Any other coding is refused (415). Nothing is sent when a body is refused.
 *
 * The route runs in Node: zlib inflates, and Next hands the route the bytes as
 * they came (it decodes no request body).
 */
import { gunzip, type InputType, type ZlibOptions } from "node:zlib";

/**
 * 4.5 MB, read as 4,500,000 bytes. Vercel refuses a function request body over
 * 4.5 MB (413 FUNCTION_PAYLOAD_TOO_LARGE) before the route runs, which was the
 * only cap on these routes; this is the smaller reading of that figure, so the
 * relay takes no body the platform would have refused. The largest real body,
 * a vault move with two post-quantum proofs, is about 0.5 MB as JSON.
 */
export const RELAY_MAX_BODY = 4_500_000;

export class RelayBodyError extends Error {
  constructor(
    message: string,
    public status: 413 | 415,
    public code: "too_large" | "unsupported_encoding"
  ) {
    super(message);
  }
}

const tooLarge = () => new RelayBodyError("The request is too large for the relay. Nothing was sent.", 413, "too_large");

/** "identity" for none, "gzip", or null for any other coding (or more than one). */
function codingOf(header: string | null): "identity" | "gzip" | null {
  const v = (header ?? "").trim().toLowerCase();
  if (v === "" || v === "identity") return "identity";
  // RFC 9110 8.4.1.3: x-gzip is gzip
  if (v === "gzip" || v === "x-gzip") return "gzip";
  return null;
}

/** The body's bytes as they arrive, refused (too_large) once they pass `max`. */
async function readCapped(stream: ReadableStream<Uint8Array> | null, max: number): Promise<Buffer> {
  if (!stream) return Buffer.alloc(0);
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    parts.push(value);
  }
  return Buffer.concat(parts, size);
}

const inflate = (raw: InputType, opts: ZlibOptions) =>
  new Promise<Buffer>((resolve, reject) => gunzip(raw, opts, (e, out) => (e ? reject(e) : resolve(out))));

/**
 * The body parsed as JSON, or null when it is not JSON (or not valid gzip, or the
 * client went away mid-body): the routes answer null as they answered a body
 * that was not JSON before. Throws RelayBodyError for a body over the cap
 * (413, too_large) or a coding the relay does not take (415, unsupported_encoding).
 */
export async function readRelayBody(req: Request, max = RELAY_MAX_BODY): Promise<unknown> {
  const coding = codingOf(req.headers.get("content-encoding"));
  if (!coding) {
    throw new RelayBodyError("The relay takes a JSON body, as it is or gzipped. Nothing was sent.", 415, "unsupported_encoding");
  }
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) throw tooLarge();
  let raw: Buffer;
  try {
    raw = await readCapped(req.body, max);
  } catch (e) {
    if (e instanceof RelayBodyError) throw e;
    return null;
  }
  let bytes: Buffer = raw;
  if (coding === "gzip") {
    try {
      // zlib stops as soon as its output passes the cap (ERR_BUFFER_TOO_LARGE)
      bytes = await inflate(raw, { maxOutputLength: max });
    } catch (e) {
      if ((e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") throw tooLarge();
      return null;
    }
  }
  try {
    // what req.json() did: UTF-8, a leading BOM dropped
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}
