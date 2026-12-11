import { NextResponse } from "next/server";
import { webhookSecretOk } from "@/lib/telegramBot/rules";
import { namesAnyChainOn } from "@/lib/namesAnyChain";
import { runNamesDesk } from "@/lib/namesDeskServer";
import { logSafe } from "@/lib/logSafe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * One pass of the names desk (lib/namesDesk): reads new payments to the desk on
 * every chain, then moves each one on (secure it, register the name, refund,
 * pay out). Vercel's cron calls it every minute (vercel.json) with
 * `Authorization: Bearer <CRON_SECRET>`. With names from other chains off, or a
 * secret missing, it does nothing. Logs counts and the names of missing settings
 * only, never a value.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || !webhookSecretOk(req.headers.get("authorization"), `Bearer ${secret}`)) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  if (!namesAnyChainOn()) return NextResponse.json({ ok: true, off: true });
  try {
    const r = await runNamesDesk();
    if ("off" in r) {
      console.warn("gloam_names_desk_off", JSON.stringify({ missing: r.off }));
      return NextResponse.json({ ok: true, off: true });
    }
    console.log("gloam_names_desk_run", JSON.stringify(r));
    return NextResponse.json({ ok: true, ...r });
  } catch (e) {
    console.error("gloam_names_desk_run_failed", logSafe(e));
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
