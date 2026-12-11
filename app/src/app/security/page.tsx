import type { Metadata } from "next";
import { ELYSIUM_ENABLED } from "@/lib/elysium";
import { BNB_ENABLED } from "@/lib/bnb";
import { ARC_ENABLED } from "@/lib/arc";
import { PQ_EVERY_MAINNET, PQ_MAINNET, PQ_MAINNET_NAMES } from "@/lib/proofSystemCopy";
import { SWAPS_PAUSED_SENTENCE, pqSwapsLiveAnywhere, swapsPausedForMove } from "@/lib/vaultSwap";
import Link from "next/link";
import type { ReactNode } from "react";
import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";

const description = PQ_MAINNET
  ? "Kann Audits reviewed Gloam's original vault contracts and found no Critical, High or Medium issues. Each finding's status in the post-quantum vaults, what the review covered, and how to report a bug."
  : "Kann Audits reviewed Gloam's vault contracts and found no Critical, High or Medium issues. The report, what it covered, what it did not, and how to report a bug.";

export const metadata: Metadata = {
  title: "Security",
  description,
  alternates: { canonical: "/security" },
  openGraph: { title: "Gloam security", description, url: "/security", siteName: "Gloam", type: "website" },
};

/** Every link to the report points here. A reissued report replaces this file and no code changes. */
const REPORT_PDF = "/audits/gloam-kann-security-review-2026-11-01.pdf";
/** Set true once the final PDF is in app/public/audits. */
const REPORT_LIVE = true;

const COMMIT = "aac9e185bbeaa6b74311236c1cc57077d928f407";
const REPO = "https://github.com/gloamtrade/gloam";

/**
 * The findings, as the report counts them. This is the only place the counts
 * live: all other copy says "no Critical, High or Medium" and gives no total.
 */
const FINDINGS = [
  { severity: "Critical", count: 0 },
  { severity: "High", count: 0 },
  { severity: "Medium", count: 0 },
  { severity: "Low", count: 3 },
  { severity: "Informational", count: 8 },
];

/** A finding's status in the post-quantum vaults, as checked against their deployed code. */
type PqStatus = "Fixed in the post-quantum vaults" | "No longer applies" | "Still open";

/**
 * Each finding in the report, with its status in the post-quantum vaults. Each
 * status was checked on 10 December 2026: the post-quantum vault is
 * ShieldPoolPayments from the same reviewed files, unchanged since the review
 * commit (git diff aac9e18 on the 10 files is empty), and its bytecode matches
 * the original vault's on its chain once the metadata is set aside. So no code
 * fix is in them. What changed around the code: a VaultOwnerGuard (not reviewed)
 * has owned each one from its deploy, with no path to setVerifier,
 * setShieldVerifier or transferOwnership, which is why I-02 and I-04 no longer
 * apply. Mark a finding fixed only when a deployed vault's code fixes it.
 */
const FINDING_LIST: { id: string; severity: "Low" | "Informational"; kann: string; title: string; pq: PqStatus; note: string }[] = [
  {
    id: "L-01",
    severity: "Low",
    kann: "Fixed (planned)",
    title: "A full deposit limit can block deposits, and the refund of a swap.",
    pq: "Still open",
    note: "The same limit check runs. Most assets there have no limit, but those that have one can fill, and a move into the new vault waits while it is full. The refund side is for the next swap routers.",
  },
  {
    id: "L-02",
    severity: "Low",
    kann: "Fixed (planned)",
    title: "A cash-out proof does not fix the fee rate or the least amount received.",
    pq: "Still open",
    note: "The proof fixes the amount and the recipient, and the fee is read when the cash out runs. It is capped at 1%, and raising it waits 3 days in public.",
  },
  {
    id: "L-03",
    severity: "Low",
    kann: "Acknowledged",
    title: "Once the note tree is full, no new notes can be made.",
    pq: "Still open",
    note: "Each post-quantum vault started with an empty tree of the same size, about a million notes. A full tree would mean a new vault and a move.",
  },
  {
    id: "I-01",
    severity: "Informational",
    kann: "Acknowledged",
    title: "Turning the cash-out fee off stops fees already owed from being collected.",
    pq: "Still open",
    note: "The same code, and the owner guard can pass this change.",
  },
  {
    id: "I-02",
    severity: "Informational",
    kann: "Acknowledged",
    title: "The owner could replace the proof checkers after the 3-day delay.",
    pq: "No longer applies",
    note: "An owner guard has held each post-quantum vault since its deploy. It has no way to replace a proof checker or hand the vault on, so nobody can, the team included. The guard was not part of the review.",
  },
  {
    id: "I-03",
    severity: "Informational",
    kann: "Acknowledged",
    title: "A cash out addressed to the vault itself locks the money.",
    pq: "Still open",
    note: "The vault still accepts it. The app, the SDK and the relay refuse the vault as a recipient.",
  },
  {
    id: "I-04",
    severity: "Informational",
    kann: "Acknowledged",
    title: "A deposit proof checker change can be queued that can never run.",
    pq: "No longer applies",
    note: "Only the owner can queue a change, and the owner guard cannot queue this one.",
  },
  {
    id: "I-05",
    severity: "Informational",
    kann: "Acknowledged",
    title: "A deposit checks its proof before the cheaper checks.",
    pq: "Still open",
    note: "The same order. A deposit that fails costs only its sender.",
  },
  {
    id: "I-06",
    severity: "Informational",
    kann: "Acknowledged",
    title: "Keeping past tree roots costs extra gas.",
    pq: "Still open",
    note: "The same tree code.",
  },
  {
    id: "I-07",
    severity: "Informational",
    kann: "Acknowledged",
    title: "The proof checker router does not check the addresses it is built with.",
    pq: "Still open",
    note: "The same code. The deploy checked each proof checker with real proofs before setup closed, and the addresses on chain match.",
  },
  {
    id: "I-08",
    severity: "Informational",
    kann: "Acknowledged",
    title: "Tokens sent straight to the vault cannot be recovered.",
    pq: "Still open",
    note: "The vault can only sweep native coin sent by mistake.",
  },
];

const count = (status: PqStatus) => FINDING_LIST.filter((f) => f.pq === status).length;
const FIXED = count("Fixed in the post-quantum vaults");
const NO_LONGER = count("No longer applies");
const OPEN = count("Still open");

const words = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven"];
const num = (n: number) => words[n] ?? String(n);
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** The findings note, from FINDING_LIST: says all are resolved only when none is still open. */
const PQ_FINDINGS_NOTE =
  OPEN === 0
    ? `Every finding is fixed or no longer applies in the post-quantum vaults.`
    : [
        FIXED > 0 ? `${cap(num(FIXED))} ${FIXED === 1 ? "is" : "are"} fixed in the post-quantum vaults.` : "The post-quantum vaults run the same vault code, so no finding is fixed in them.",
        NO_LONGER > 0 ? `${cap(num(NO_LONGER))} no longer ${NO_LONGER === 1 ? "applies" : "apply"}, because an owner guard holds each vault.` : "",
        `${cap(num(OPEN))} of the ${num(FINDING_LIST.length)} ${OPEN === 1 ? "is" : "are"} still open.`,
      ]
        .filter(Boolean)
        .join(" ");

const REVIEWED = [
  "ShieldPoolCore",
  "ShieldPoolPayments",
  "ChangeTimelock",
  "IncrementalMerkleTreePoseidon",
  "NoteLibPoseidon",
  "DualProofVerifier",
  "4 interfaces",
];

const NOT_REVIEWED = [
  "Swap routers: GloamVaultSwap, GloamVaultSwap2, GloamVaultSwapV4, V4b and V4c, GloamVaultSwapTempo and GloamVaultSwapTempo2, with SwapEscrow and SwapEscrow2. These have had internal review only: the post-quantum routers (V4c and GloamVaultSwapTempo2 bound to the post-quantum vaults) twice on 10 December 2026, the others most recently on 7 November 2026. An outside review of them is being sourced",
  "VaultOwnerGuard",
  "GloamPayMemo",
  "Generated verifiers",
  "Circuits",
  "The app and the relay",
  "The MCP server and the SDK",
  ...(PQ_MAINNET
    ? [
        "The post-quantum vaults' proof checkers: PQShieldVerifier, PQUnshieldVerifier and PQTransferVerifier, their data contracts, and PQInputCheck",
        "The move router: GloamVaultMigrate and MigrateEscrow",
        "GloamProofStage",
      ]
    : []),
];

/** The internal testing of the post-quantum vaults, each in contracts/test or app/scripts. */
const PQ_TESTS = [
  "Fork tests on each mainnet with real proofs: a note moved out of the live original vault, then sent privately and cashed out in the new vault, with copied calls refused (PQMigrateFork)",
  "Fork tests against all six live post-quantum vaults with real proofs: a cash out and a private send sent in parts through GloamProofStage, as the relay sends them (PQStageFork)",
  "Foundry tests of the post-quantum vault, the move router and GloamProofStage",
  "The deploy itself: each proof checker had to accept a real proof and refuse a changed one, through the vault's own checkers, before setup closed",
  "Self-tests of the app, the SDK and the relay for moves and for sends in parts",
];

const inlineLink =
  "text-foreground underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-foreground";

const rowLink = `inline-flex min-h-10 items-center ${inlineLink}`;

const REVIEW: { label: string; value: ReactNode }[] = [
  {
    label: "Reviewer",
    value: (
      <a href="https://kannaudits.com" target="_blank" rel="noreferrer" className={inlineLink}>
        Kann Audits
      </a>
    ),
  },
  { label: "Report date", value: "1 November 2026" },
  { label: "Review period", value: "26 to 30 October 2026" },
  { label: "Team", value: "5 researchers" },
  { label: "Method", value: "Manual review plus Kann's AI model" },
  {
    label: "Commit",
    value: (
      <a href={`${REPO}/tree/${COMMIT}`} target="_blank" rel="noreferrer" className={`tnum ${inlineLink}`}>
        {COMMIT.slice(0, 7)}
      </a>
    ),
  },
  { label: "Size", value: "668 nSLOC across 10 files" },
];

function Section({
  id,
  title,
  note,
  children,
}: {
  id: string;
  title: string;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className="mx-auto max-w-[1240px] scroll-mt-20 px-6 pt-20 sm:pt-28"
    >
      <div className="grid grid-cols-1 gap-10 border-t border-line pt-14 lg:grid-cols-[1fr_2fr] lg:gap-12">
        <div>
          <h2 id={`${id}-title`} className="t-display-l max-w-[12ch]">
            {title}
          </h2>
          {note ? <p className="mt-5 max-w-[36ch] text-[15px] leading-relaxed text-soft">{note}</p> : null}
        </div>
        <div className="min-w-0">{children}</div>
      </div>
    </section>
  );
}

function ScopeList({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="min-w-0">
      <h3 className="t-title">{title}</h3>
      <ul className="mt-4 divide-y divide-line border-y border-line text-[15px] leading-snug text-soft">
        {items.map((item) => (
          <li key={item} className="py-3 [overflow-wrap:anywhere]">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function SecurityPage() {
  return (
    <div className="relative min-h-screen bg-panel text-foreground">
      <Header />

      <main>
        <section className="mx-auto max-w-[1240px] px-6 pt-12 sm:pt-20">
          <h1 className="t-display-xl">Security</h1>
          <p className="mt-6 max-w-[52ch] text-pretty text-[18px] leading-relaxed text-soft sm:text-[20px]">
            {PQ_MAINNET ? (
              <>
                Kann Audits reviewed the original vault contracts (report, 1 November 2026) and found no Critical, High
                or Medium issues. The post-quantum vaults, live since 9 December 2026, run the same vault code with new
                proof checkers. They have not had an outside review yet.
              </>
            ) : (
              <>
                Kann Audits reviewed the vault contracts (report, 1 November 2026) and found no Critical, High or Medium
                issues. The review covered the vault contracts only.
              </>
            )}
          </p>
          <div className="mt-9 flex flex-wrap items-center gap-x-7 gap-y-4">
            {REPORT_LIVE ? (
            <a href={REPORT_PDF} target="_blank" rel="noreferrer" className="btn btn-ink">
              Open the report
            </a>
            ) : (
              <span className="btn btn-ink" aria-disabled="true">Full report coming shortly</span>
            )}
            <a href="#report" className="gl-arrowlink">
              Report a bug <span aria-hidden>→</span>
            </a>
          </div>
        </section>

        <Section
          id="findings"
          title="Findings"
          note={
            PQ_MAINNET
              ? `Kann labels L-01 and L-02 Fixed because fixes were planned, and the rest Acknowledged. ${PQ_FINDINGS_NOTE}`
              : "Kann labels L-01 and L-02 Fixed because fixes are planned, and the rest Acknowledged. None of these changes are live yet. The vault cannot be upgraded, so changes land in the next vault."
          }
        >
          <dl className="grid grid-cols-3 gap-x-6 gap-y-10 sm:grid-cols-5">
            {FINDINGS.map((f) => (
              <div key={f.severity} className="flex flex-col-reverse justify-end border-t border-foreground pt-5">
                <dt className="mt-2 text-[14px] text-mute">{f.severity}</dt>
                <dd className="t-display-l tnum">{f.count}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-14">
            <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
              <h3 className="t-title">Each finding</h3>
              <p className="text-[13px] text-mute">
                {PQ_MAINNET ? "Status in the post-quantum vaults, checked 10 December 2026" : "Kann's label"}
              </p>
            </div>
            <ul className="mt-4 divide-y divide-line border-y border-line">
              {FINDING_LIST.map((f) => (
                <li key={f.id} className="grid grid-cols-1 gap-x-8 gap-y-2 py-4 sm:grid-cols-[1fr_auto]">
                  <div className="min-w-0">
                    <p className="text-[15px] leading-snug text-foreground">
                      <span className="tnum text-mute">{f.id}</span>
                      <span className="mx-2 text-faint" aria-hidden>
                        ·
                      </span>
                      {f.title}
                    </p>
                    {PQ_MAINNET && <p className="mt-1.5 max-w-[60ch] text-[13.5px] leading-relaxed text-mute">{f.note}</p>}
                  </div>
                  <p className="text-[13.5px] sm:text-right">
                    {PQ_MAINNET ? (
                      <span className={f.pq === "Still open" ? "text-soft" : "text-sealed"}>{f.pq}</span>
                    ) : (
                      <span className="text-soft">{f.kann}</span>
                    )}
                    <span className="block text-[12.5px] text-mute">{PQ_MAINNET ? `Kann: ${f.kann}` : f.severity}</span>
                  </p>
                </li>
              ))}
            </ul>
          </div>
        </Section>

        <Section id="review" title="The review">
          <dl className="divide-y divide-line border-y border-line text-[15px]">
            {REVIEW.map((r) => (
              <div key={r.label} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 py-3.5">
                <dt className="text-mute">{r.label}</dt>
                <dd className="text-foreground">{r.value}</dd>
              </div>
            ))}
          </dl>
        </Section>

        <Section id="scope" title="What it covered" note="These files at that commit, and nothing else.">
          <div className="grid grid-cols-1 gap-12 sm:grid-cols-2 sm:gap-8">
            <ScopeList title="Reviewed" items={REVIEWED} />
            <ScopeList title="Not reviewed" items={NOT_REVIEWED} />
          </div>
          <p className="mt-10 max-w-[60ch] text-[15px] leading-relaxed text-mute">
            The 10 reviewed files have not changed on main since that commit. The {PQ_MAINNET ? "original vault" : "deployed vault"}{" "}
            has identical bytecode on Robinhood Chain, Tempo, Base and Ethereum.
            {ELYSIUM_ENABLED &&
              ` Elysium's ${PQ_MAINNET ? "original " : ""}vault went live after the review. It is built from the same reviewed files, and its owner is a VaultOwnerGuard from the deploy, which the review did not cover.`}
            {BNB_ENABLED &&
              ` BNB Chain's ${PQ_MAINNET ? "original " : ""}vault went live after the review too, built from the same reviewed files and owned the same way.`}
            {ARC_ENABLED &&
              " Arc's vault went live after the review too, built from the same reviewed files. Its owner is VaultOwnerGuardArc, the same guard without the sweep, which the review did not cover."}
            {PQ_MAINNET &&
              ` Each post-quantum vault is built from the same reviewed files, and its bytecode matches the original vault's on the same chain${ARC_ENABLED ? " (Arc has no original vault: its vault's bytecode matches the others')" : ""}. Its proof checkers are new, and the review did not cover them.`}
          </p>
          <Link href="/verify#contracts" className="gl-arrowlink mt-5">
            Check the contracts <span aria-hidden>→</span>
          </Link>
        </Section>

        {PQ_MAINNET && (
          <Section
            id="post-quantum"
            title="Post-quantum vaults"
            note={`Live since 9 December 2026 on ${PQ_EVERY_MAINNET ? "every mainnet" : PQ_MAINNET_NAMES}. Not reviewed by an outside firm yet: Kann's review covered the original vaults.`}
          >
            <p className="max-w-[60ch] text-[15px] leading-relaxed text-soft">
              Each post-quantum vault runs the vault code Kann reviewed, unchanged. What is new is how it checks proofs:
              hash-based verifiers for deposits, cash outs and private sends, each behind an input check that caps a
              proof&apos;s size and checks its inputs. A move router takes a note from the original vault to the new one,
              and GloamProofStage sends a cash out or private send that is too large for one transaction in parts. These
              are listed above under Not reviewed.
            </p>
            <div className="mt-10">
              <h3 className="t-title">Tested internally</h3>
              <ul className="mt-4 divide-y divide-line border-y border-line text-[15px] leading-snug text-soft">
                {PQ_TESTS.map((t) => (
                  <li key={t} className="py-3 [overflow-wrap:anywhere]">
                    {t}
                  </li>
                ))}
              </ul>
            </div>
            <p className="mt-10 max-w-[60ch] text-[15px] leading-relaxed text-mute">
              The original vaults still hold the notes made before the move, until their owners move them or cash out.
              An owner guard holds each of them too, so each finding&apos;s status above is the same there.
            </p>
            <Link href="/verify#contracts" className="gl-arrowlink mt-5">
              See every vault, guard and router <span aria-hidden>→</span>
            </Link>
          </Section>
        )}

        <Section id="limits" title="What it does not change">
          <div className="grid grid-cols-1 gap-10 sm:grid-cols-2">
            <div className="border-t border-foreground pt-5">
              <p className="text-[18px] leading-snug tracking-[-0.01em]">Deposit limits</p>
              <p className="mt-3 text-[14px] leading-relaxed text-mute">
                Mainnet has deposit limits. A review lowers risk. It does not remove it.
              </p>
            </div>
            <div className="border-t border-foreground pt-5">
              <p className="text-[18px] leading-snug tracking-[-0.01em]">The owner&apos;s power</p>
              <p className="mt-3 text-[14px] leading-relaxed text-mute">
                No admin withdraw, timelocked rule changes. An owner guard holds each mainnet vault
                {PQ_MAINNET ? ", original and post-quantum alike" : ""}. It passes on deposit limit and fee changes,
                which wait 3 days in public, and can lower a limit or the fee at once. It cannot replace a proof checker
                or hand the vault on. The Gloam Owner Safe, 2 of 3, runs the guards
                {ELYSIUM_ENABLED ? " (on Elysium, the owner wallet)" : ""}.
              </p>
            </div>
            <div className="border-t border-foreground pt-5">
              <p className="text-[18px] leading-snug tracking-[-0.01em]">Swap routers</p>
              <p className="mt-3 text-[14px] leading-relaxed text-mute">
                {swapsPausedForMove() ? `${SWAPS_PAUSED_SENTENCE} ` : ""}The routers were not part of Kann&apos;s review.
                {pqSwapsLiveAnywhere()
                  ? " New swaps go through the post-quantum routers, which have had internal review only. Two issues reported in the earlier routers are narrowed there: a swap has an exit when its refund can't land, and a refund forced by sending a swap's first step alone costs the vault's fee and 0.1%, not 1%. Both stay open in the earlier routers, which take no new swaps."
                  : " Two issues reported in the live routers stay open until the next routers ship."}
              </p>
            </div>
          </div>
          <Link href="/docs/threat-model" className="gl-arrowlink mt-8">
            Read the threat model <span aria-hidden>→</span>
          </Link>
        </Section>

        <Section
          id="report"
          title="Report a bug"
          note="Tell us privately, and please don't post details until a fix ships."
        >
          <ul className="divide-y divide-line border-y border-line text-[15px]">
            <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 py-3">
              <span className="text-mute">Email</span>
              <a href="mailto:hello@gloam.trade?subject=Security" className={rowLink}>
                hello@gloam.trade, with Security in the subject
              </a>
            </li>
            <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 py-3">
              <span className="text-mute">Direct message</span>
              <a href="https://x.com/gloamtrade" target="_blank" rel="noreferrer" className={rowLink}>
                @gloamtrade on X
              </a>
            </li>
            <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 py-3">
              <span className="text-mute">Policy</span>
              <a
                href={`${REPO}/blob/main/SECURITY.md#reporting-a-vulnerability`}
                target="_blank"
                rel="noreferrer"
                className={rowLink}
              >
                SECURITY.md
              </a>
            </li>
          </ul>
          <p className="mt-6 max-w-[60ch] text-[14px] leading-relaxed text-mute">
            Test on a fork, a local chain or the testnet, never against the mainnet pools. Gloam does not run a paid bug
            bounty yet.
          </p>
        </Section>
      </main>

      <Footer />
    </div>
  );
}
