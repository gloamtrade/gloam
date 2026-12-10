/**
 * A short plain-text note to the team inbox, sent through the same Resend
 * account and sender as the email updates (lib/updatesMail). Server only.
 *
 * Used for what the team should see without opening anything: a bug report
 * Glim saved from the Telegram group. Mail off (no RESEND_API_KEY) or a
 * refusal from Resend just means no email: the report is still stored and
 * still in the owner's /report.
 */
import "server-only";
import type { BugReport } from "@/lib/telegramBot/store";
import { mailConfig, resendBatch } from "@/lib/updatesMail";

export const TEAM_INBOX = "hello@gloam.trade";

type Fetch = typeof fetch;

/** One line, no control characters, at most `max` characters: safe for a subject. */
function oneLine(s: string, max: number): string {
  const t = s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Sends one note to the team inbox. Never throws; true only when Resend took it. */
export async function mailTeam(
  subject: string,
  text: string,
  opts: { idempotencyKey?: string; fetch?: Fetch } = {},
): Promise<boolean> {
  const cfg = mailConfig();
  if (!cfg.on) return false;
  try {
    const out = await resendBatch(
      cfg.apiKey,
      [{ from: cfg.from, to: [TEAM_INBOX], subject: oneLine(subject, 140), text }],
      opts.idempotencyKey ?? null,
      opts.fetch,
    );
    return out.kind === "sent";
  } catch {
    return false;
  }
}

/** The email for one bug report: who, where, the text and a link to the message. */
export function bugReportMail(r: BugReport): { subject: string; text: string } {
  const who = r.username ? `${r.firstName || "Someone"} (@${r.username})` : r.firstName || "Someone";
  const subject = `Bug report from ${oneLine(who, 60)}: ${oneLine(r.text, 70)}`;
  const text = [
    `${who} reported a problem in ${r.thread} on Telegram.`,
    "",
    r.text,
    "",
    r.link ? `Message: ${r.link}` : "Sent in a direct message, so there is no link to it.",
    `Telegram user ID: ${r.userId}`,
    `Saved: ${new Date(r.createdAt).toISOString().replace("T", " ").slice(0, 16)} UTC`,
  ].join("\n");
  return { subject, text };
}

/** Emails one saved bug report to the team inbox, once (Resend's idempotency key is the report's id). */
export async function mailBugReport(r: BugReport, opts: { fetch?: Fetch } = {}): Promise<boolean> {
  const { subject, text } = bugReportMail(r);
  return mailTeam(subject, text, { idempotencyKey: `gloam-bug/${r.id}`, fetch: opts.fetch });
}
