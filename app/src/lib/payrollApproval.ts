/**
 * Payroll approvals: a second person approves a run before the payer's device
 * proves or sends any of it. Behind NEXT_PUBLIC_PAYROLL_APPROVALS
 * (lib/payrollApprovalsFlag), off by default.
 *
 * What it is: a rule the Gloam app checks on the payer's device. The approver
 * signs the exact run with their own wallet (EIP-712, no transaction): who
 * pays, the network, vault and asset, the total, how many people, the schedule
 * and payday, and a salted hash of every line (name, Gloam address, amount,
 * note). Before it builds a new payment, the payroll engine (lib/payroll
 * runHeld) asks approvalGate, which refuses unless a signature from a listed
 * approver matches the run as it is now and has not expired. A changed run
 * needs a fresh approval; a rejection carries a short reason.
 *
 * What it is not: an on-chain multisig. The money stays in the payer's private
 * balance and the vault takes any valid proof from its owner, so the payer's
 * keys can still move it outside this app (the SDK, another client, a browser
 * with no approvers set). The approvers list lives in the payer's browser, and
 * a change to it waits POLICY_DELAY_MS, so the rule can't be dropped on the spot.
 *
 * Nothing here talks to a server. A request goes to the approver, and the
 * signed reply comes back, as links whose data rides in the URL fragment,
 * which browsers never send. The relay sees a payroll payment exactly as
 * before: it never holds a run, so there is nothing for it to check.
 *
 * No browser APIs and no app state: the self-test runs it in Node
 * (scripts/selftest-payroll-approvals.mts).
 */
import {
  encodeAbiParameters,
  getAddress,
  isAddress,
  keccak256,
  recoverMessageAddress,
  recoverTypedDataAddress,
  type Address,
  type Hex,
} from "viem";
import type { PayrollBatch, PayrollRow } from "./payroll";
import { WALLET_DOMAIN_CHAINS } from "./vote/core";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** No chainId: one approval is for one run, whose network is inside it. */
export const APPROVAL_DOMAIN = { name: "Gloam payroll approval", version: "1" } as const;
/** The first line the approver's wallet shows. */
export const APPROVAL_PURPOSE = "Gloam payroll approval. Signing this moves no money.";

export const APPROVAL_TYPES = {
  PayrollRun: [
    { name: "id", type: "string" },
    { name: "title", type: "string" },
    { name: "payer", type: "address" },
    { name: "chainId", type: "uint256" },
    { name: "vault", type: "address" },
    { name: "asset", type: "address" },
    { name: "total", type: "uint256" },
    { name: "people", type: "uint256" },
    { name: "schedule", type: "string" },
    { name: "payday", type: "string" },
    { name: "lines", type: "bytes32" },
  ],
  PayrollApproval: [
    { name: "purpose", type: "string" },
    { name: "decision", type: "string" },
    { name: "run", type: "PayrollRun" },
    { name: "reason", type: "string" },
    { name: "approver", type: "address" },
    { name: "signedAt", type: "uint64" },
    { name: "expiresAt", type: "uint64" },
  ],
} as const;

/** How long an approval lasts once signed. */
export const APPROVAL_TTL_MS = 3 * DAY;
/** The longest an approval may say it lasts: one that claims more is refused. */
export const APPROVAL_MAX_TTL_MS = 7 * DAY;
/** A signature dated further ahead than this (a wrong clock) is refused. */
export const APPROVAL_MAX_AHEAD_MS = 5 * MINUTE;
/** A change to the approvers waits this long once approvals are on. */
export const POLICY_DELAY_MS = DAY;
export const MAX_APPROVERS = 5;
export const REASON_MAX = 140;
/** The longest smart-wallet signature taken (ERC-1271 and ERC-6492 run long). */
const MAX_SIGNATURE_HEX = 6_000;
/** A run the request link can describe: payroll lists are capped well below this. */
const MAX_PEOPLE = 2_000;

// ------------------------------------------------------------------ the run

/** One line as approved: what decides who gets paid what. Status and receipts are left out. */
export type ApprovalLine = Pick<PayrollRow, "name" | "kind" | "recipient" | "amount"> & {
  payName?: string;
  note?: string;
};

/** What the approver signs about a run. Amounts in raw units, as strings. */
export type RunSummary = {
  id: string;
  title: string;
  payer: Address;
  chainId: number;
  vault: Address;
  asset: Address;
  total: string;
  people: number;
  /** The schedule the run pays, or "". */
  schedule: string;
  /** The payday it covers (YYYY-MM-DD), or "". */
  payday: string;
  /** linesHash of every line, with the run's salt. */
  lines: Hex;
};

/** The fields of a run the approval covers. */
export type RunShape = Pick<PayrollBatch, "id" | "title" | "employer" | "chainId" | "pool" | "asset" | "scheduleId" | "payday"> & {
  rows: readonly ApprovalLine[];
};

export function approvalLines(rows: readonly ApprovalLine[]): ApprovalLine[] {
  return rows.map((r) => ({
    name: r.name,
    kind: r.kind,
    recipient: r.recipient,
    amount: r.amount,
    ...(r.payName ? { payName: r.payName } : {}),
    ...(r.note ? { note: r.note } : {}),
  }));
}

const LINE_TUPLE = {
  type: "tuple[]",
  components: [
    { name: "name", type: "string" },
    { name: "kind", type: "string" },
    { name: "payName", type: "string" },
    { name: "recipient", type: "string" },
    { name: "amount", type: "uint256" },
    { name: "note", type: "string" },
  ],
} as const;

/**
 * One hash over every line, in order. The salt (random per request, kept by
 * the payer) means the hash alone can't confirm a guess at who is paid what.
 */
export function linesHash(rows: readonly ApprovalLine[], salt: Hex): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, LINE_TUPLE],
      [
        salt,
        rows.map((r) => ({
          name: r.name,
          kind: r.kind,
          payName: r.payName ?? "",
          recipient: r.recipient,
          amount: BigInt(r.amount),
          note: r.note ?? "",
        })),
      ]
    )
  );
}

export function runTotal(rows: readonly Pick<ApprovalLine, "amount">[]): bigint {
  return rows.reduce((s, r) => s + BigInt(r.amount), 0n);
}

export function runSummary(run: RunShape, salt: Hex): RunSummary {
  return {
    id: run.id,
    title: run.title,
    payer: getAddress(run.employer),
    chainId: run.chainId,
    vault: getAddress(run.pool),
    asset: getAddress(run.asset),
    total: runTotal(run.rows).toString(),
    people: run.rows.length,
    schedule: run.scheduleId ?? "",
    payday: run.payday ?? "",
    lines: linesHash(run.rows, salt),
  };
}

const SUMMARY_KEYS = ["id", "title", "payer", "chainId", "vault", "asset", "total", "people", "schedule", "payday", "lines"] as const;

/** The same run, field for field (addresses in any case). `ignoreId` compares the content only. */
export function sameRun(a: RunSummary, b: RunSummary, { ignoreId = false } = {}): boolean {
  return SUMMARY_KEYS.every((k) => {
    if (ignoreId && k === "id") return true;
    const x = a[k];
    const y = b[k];
    return typeof x === "string" && typeof y === "string" ? x.toLowerCase() === y.toLowerCase() : x === y;
  });
}

/** A fresh 32-byte salt for one request. */
export function newSalt(): Hex {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}` as Hex;
}

// ------------------------------------------------------------------ the signature

export type ApprovalDecision = "approve" | "reject";

/** The signed reply: the run as the approver saw it, their decision, and the signature. */
export type RunApproval = {
  v: 1;
  run: RunSummary;
  decision: ApprovalDecision;
  /** Why, for a rejection. "" for an approval. */
  reason: string;
  approver: Address;
  /** Unix seconds. */
  signedAt: number;
  expiresAt: number;
  signature: Hex;
};

export type ApprovalMessage = Omit<RunApproval, "v" | "signature">;

/** A rejection's reason: one line, no control characters, at most REASON_MAX. */
export function cleanReason(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, REASON_MAX);
}

/** The message an approver signs for `run`, now. */
export function approvalMessage(args: {
  run: RunSummary;
  decision: ApprovalDecision;
  reason?: string;
  approver: Address;
  now?: number;
}): ApprovalMessage {
  const signedAt = Math.floor((args.now ?? Date.now()) / 1000);
  return {
    run: args.run,
    decision: args.decision,
    reason: args.decision === "reject" ? cleanReason(args.reason ?? "") : "",
    approver: getAddress(args.approver),
    signedAt,
    expiresAt: signedAt + APPROVAL_TTL_MS / 1000,
  };
}

/** The typed data for signTypedData and for checking it. */
export function approvalTypedData(m: ApprovalMessage) {
  return {
    domain: APPROVAL_DOMAIN,
    types: APPROVAL_TYPES,
    primaryType: "PayrollApproval" as const,
    message: {
      purpose: APPROVAL_PURPOSE,
      decision: m.decision,
      run: {
        ...m.run,
        chainId: BigInt(m.run.chainId),
        total: BigInt(m.run.total),
        people: BigInt(m.run.people),
      },
      reason: m.reason,
      approver: m.approver,
      signedAt: BigInt(m.signedAt),
      expiresAt: BigInt(m.expiresAt),
    },
  };
}

/** The same message as plain text, for a wallet that can't sign typed data. It names everything the typed data does. */
export function approvalText(m: ApprovalMessage): string {
  return [
    APPROVAL_PURPOSE,
    `Decision: ${m.decision}`,
    `Run: ${m.run.id}`,
    `Title: ${m.run.title}`,
    `Payer: ${m.run.payer}`,
    `Chain: ${m.run.chainId}`,
    `Vault: ${m.run.vault}`,
    `Asset: ${m.run.asset}`,
    `Total: ${m.run.total}`,
    `People: ${m.run.people}`,
    `Schedule: ${m.run.schedule}`,
    `Payday: ${m.run.payday}`,
    `Lines: ${m.run.lines}`,
    `Reason: ${m.reason}`,
    `Approver: ${m.approver}`,
    `Signed at: ${m.signedAt}`,
    `Expires at: ${m.expiresAt}`,
  ].join("\n");
}

/** Every address the signature recovers to under the forms a wallet may have signed. */
async function recoverCandidates(m: ApprovalMessage, signature: Hex): Promise<Address[]> {
  const out: Address[] = [];
  const add = async (f: () => Promise<Address>) => {
    try {
      out.push(await f());
    } catch {
      /* not this form */
    }
  };
  const typed = approvalTypedData(m);
  await add(() => recoverTypedDataAddress({ ...typed, signature }));
  await add(() => recoverMessageAddress({ message: approvalText(m), signature }));
  // Some wallets write a chainId into a domain that has none: still this approval.
  for (const chainId of WALLET_DOMAIN_CHAINS) {
    await add(() => recoverTypedDataAddress({ ...typed, domain: { ...APPROVAL_DOMAIN, chainId }, signature }));
  }
  return out;
}

/** A smart wallet's signature, checked on chain (ERC-1271, ERC-6492). Optional. */
export type ContractCheck = (args: {
  typed: ReturnType<typeof approvalTypedData>;
  text: string;
  signature: Hex;
  signer: Address;
  chainId: number;
}) => Promise<boolean>;

/** Whether `signature` is `m.approver`'s over `m`. */
export async function signedBy(m: ApprovalMessage, signature: Hex, contractCheck?: ContractCheck): Promise<boolean> {
  const want = m.approver.toLowerCase();
  if ((await recoverCandidates(m, signature)).some((a) => a.toLowerCase() === want)) return true;
  if (!contractCheck) return false;
  try {
    return await contractCheck({
      typed: approvalTypedData(m),
      text: approvalText(m),
      signature,
      signer: m.approver,
      chainId: m.run.chainId,
    });
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ approvers

/** Someone who may approve: a wallet, or a Gloam name pinned to the wallet that held it when it was added. */
export type Approver = { kind: "wallet"; address: Address } | { kind: "name"; name: string; holder: Address };

/**
 * The approvers, as kept in the payer's browser. With approvers set, a change
 * waits in `pending` until `at`; turning approvals on from none is at once.
 */
export type ApprovalPolicy = {
  v: 1;
  approvers: Approver[];
  pending?: { approvers: Approver[]; at: number };
};

export function approverKey(a: Approver): string {
  return a.kind === "wallet" ? `wallet:${a.address.toLowerCase()}` : `name:${a.name}:${a.holder.toLowerCase()}`;
}

export function sameApprovers(a: readonly Approver[], b: readonly Approver[]): boolean {
  const x = a.map(approverKey).sort();
  const y = b.map(approverKey).sort();
  return x.length === y.length && x.every((k, i) => k === y[i]);
}

/** The approvers in force at `now`: a pending change counts once its time has come. */
export function approversNow(policy: ApprovalPolicy | null | undefined, now: number): Approver[] {
  if (!policy) return [];
  return policy.pending && now >= policy.pending.at ? policy.pending.approvers : policy.approvers;
}

/** The list the payer is working towards: a pending change, else what is in force. */
export function approversNext(policy: ApprovalPolicy | null | undefined, now: number): Approver[] {
  if (!policy) return [];
  return policy.pending && now < policy.pending.at ? policy.pending.approvers : approversNow(policy, now);
}

/**
 * The policy after the payer asks for `next`. From no approvers it applies at
 * once. Otherwise it waits POLICY_DELAY_MS from now (a second change restarts
 * the wait), and asking for what is in force cancels a pending change.
 */
export function changePolicy(policy: ApprovalPolicy | null | undefined, next: readonly Approver[], now: number): ApprovalPolicy {
  const current = approversNow(policy, now);
  const list = [...next];
  if (current.length === 0 || sameApprovers(current, list)) return { v: 1, approvers: list };
  return { v: 1, approvers: current, pending: { approvers: list, at: now + POLICY_DELAY_MS } };
}

/** "@ada" or "0x12ab…cd34". */
export function approverLabel(a: Approver): string {
  return a.kind === "name" ? `@${a.name}` : shortAddr(a.address);
}

export function shortAddr(a: string): string {
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

/** Same rule as lib/gloamNames isValidName, kept here so this module stays light. */
const NAME_RE = /^[a-z0-9_]{3,20}$/;

/** What someone typed as an approver: a wallet, a Gloam name to look up, or why neither. */
export function parseApproverInput(raw: string): { kind: "wallet"; address: Address } | { kind: "name"; name: string } | { error: string } {
  const text = raw.trim();
  if (!text) return { error: "Enter a wallet address or a Gloam name." };
  if (/^0x/i.test(text)) {
    return isAddress(text, { strict: false }) ? { kind: "wallet", address: getAddress(text) } : { error: "That wallet address isn't complete." };
  }
  const name = text.replace(/^@/, "").toLowerCase();
  return NAME_RE.test(name) ? { kind: "name", name } : { error: "Enter a wallet address (0x…) or a Gloam name (@name)." };
}

// ------------------------------------------------------------------ the check

/** An approval kept with a run: the payer's salt and the approver's signed reply. */
export type StoredApproval = { salt: Hex; reply: RunApproval };

export type ApprovalProblem = "missing" | "rejected" | "expired" | "changed" | "not_listed" | "self" | "name_failed" | "bad";

export type ApprovalCheck =
  | { ok: true; approver: Approver; reply: RunApproval }
  | { ok: false; code: ApprovalProblem; message: string; approver?: Approver };

/** The wallet holding a Gloam name now: null for nobody, "failed" when it couldn't be read. */
export type HolderReader = (name: string) => Promise<Address | null | "failed">;

export const APPROVAL_MISSING = "This run needs an approval before anything is sent.";
export const APPROVAL_CHANGED = "This run changed after it was approved. Ask for a fresh approval.";
export const APPROVAL_SELF = "The wallet that pays a run can't approve it.";
export const APPROVAL_BAD = "This approval's signature doesn't check out. Ask for a fresh one.";
export const APPROVAL_EXPIRED = "The approval expired. Ask for a fresh one.";

/**
 * Whether `approval` lets `run` pay now, under `approvers`. Checked against
 * the run as it is (a run that changed after it was signed fails), the signer
 * against the list (a name must still be held by the wallet it was pinned to),
 * then the signature over the run as it is now, then the time.
 */
export async function checkRunApproval(args: {
  run: RunShape;
  approval: StoredApproval | undefined;
  approvers: readonly Approver[];
  now: number;
  readHolder?: HolderReader;
  contractCheck?: ContractCheck;
}): Promise<ApprovalCheck> {
  const { run, approval, approvers, now } = args;
  if (!approval) return { ok: false, code: "missing", message: APPROVAL_MISSING };
  const { salt, reply } = approval;
  if (!isReply(reply) || !/^0x[0-9a-fA-F]{64}$/.test(salt)) return { ok: false, code: "bad", message: APPROVAL_BAD };

  let expected: RunSummary;
  try {
    expected = runSummary(run, salt);
  } catch {
    return { ok: false, code: "changed", message: APPROVAL_CHANGED };
  }
  if (!sameRun(expected, reply.run)) return { ok: false, code: "changed", message: APPROVAL_CHANGED };

  const signer = reply.approver.toLowerCase();
  if (signer === run.employer.toLowerCase()) return { ok: false, code: "self", message: APPROVAL_SELF };

  // The signer must be on the list: a wallet as listed, or the wallet a listed name is pinned to and still held by.
  const listed = approvers.find((a) => (a.kind === "wallet" ? a.address : a.holder).toLowerCase() === signer);
  if (!listed) {
    return {
      ok: false,
      code: "not_listed",
      message: `Signed by ${shortAddr(reply.approver)}, who is not one of your approvers.`,
    };
  }
  if (listed.kind === "name") {
    const holder = args.readHolder ? await args.readHolder(listed.name).catch(() => "failed" as const) : "failed";
    if (holder === "failed") {
      return {
        ok: false,
        code: "name_failed",
        message: `Couldn't read @${listed.name} to check the approval. Try again in a moment.`,
        approver: listed,
      };
    }
    if (!holder || holder.toLowerCase() !== signer) {
      return {
        ok: false,
        code: "not_listed",
        message: `@${listed.name} is held by another wallet now. Check your approvers.`,
        approver: listed,
      };
    }
  }

  // The signature over the run as it is now, never the copy the reply carries.
  const message: ApprovalMessage = {
    run: expected,
    decision: reply.decision,
    reason: reply.reason,
    approver: getAddress(reply.approver),
    signedAt: reply.signedAt,
    expiresAt: reply.expiresAt,
  };
  if (!(await signedBy(message, reply.signature, args.contractCheck))) {
    return { ok: false, code: "bad", message: APPROVAL_BAD, approver: listed };
  }

  if (reply.decision === "reject") {
    return {
      ok: false,
      code: "rejected",
      message: `Rejected by ${approverLabel(listed)}${reply.reason ? `: ${reply.reason}` : "."}`,
      approver: listed,
    };
  }
  const signedMs = reply.signedAt * 1000;
  const expiresMs = reply.expiresAt * 1000;
  if (signedMs > now + APPROVAL_MAX_AHEAD_MS || expiresMs <= signedMs || expiresMs - signedMs > APPROVAL_MAX_TTL_MS) {
    return { ok: false, code: "bad", message: APPROVAL_BAD, approver: listed };
  }
  if (now >= expiresMs) return { ok: false, code: "expired", message: APPROVAL_EXPIRED, approver: listed };
  return { ok: true, approver: listed, reply };
}

/**
 * The engine's gate (PayrollEngineDeps.approval): why `batch` may not build a
 * new payment, or null when it may. undefined, so the engine runs exactly as
 * before, when approvals are off or no approver is in force.
 */
export function approvalGate(opts: {
  on: boolean;
  approvers: readonly Approver[];
  readHolder?: HolderReader;
  contractCheck?: ContractCheck;
  now?: () => number;
}): ((batch: PayrollBatch) => Promise<string | null>) | undefined {
  if (!opts.on || opts.approvers.length === 0) return undefined;
  const approvers = [...opts.approvers];
  return async (batch) => {
    const r = await checkRunApproval({
      run: batch,
      approval: batch.approval,
      approvers,
      now: (opts.now ?? Date.now)(),
      readHolder: opts.readHolder,
      contractCheck: opts.contractCheck,
    });
    return r.ok ? null : r.message;
  };
}

// ------------------------------------------------------------------ links

/** What the payer sends the approver. `lines` and `salt` only when the payer chose to show each line. */
export type ApprovalRequest = { v: 1; run: RunSummary; lines?: ApprovalLine[]; salt?: Hex };

export const REQUEST_PATH = "/app/payroll/approve";
export const REPLY_PATH = "/app/payroll";
const REQUEST_KEY = "r";
const REPLY_KEY = "approval";
/** A fragment longer than this is not read. */
const MAX_PAYLOAD = 600_000;

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): string {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "===".slice((b64.length + 3) % 4));
  return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

/** The payload after `#key=` in a link, a bare fragment, or the payload itself. */
function payloadFrom(input: string, key: string): string | null {
  const text = input.trim();
  if (!text || text.length > MAX_PAYLOAD) return null;
  const at = text.indexOf("#");
  const frag = at >= 0 ? text.slice(at + 1) : text;
  const params = new URLSearchParams(frag);
  const value = params.get(key) ?? (frag.includes("=") ? null : frag);
  return value && /^[A-Za-z0-9_-]+$/.test(value) ? value : null;
}

function decodeJson(payload: string | null): unknown {
  if (!payload) return null;
  try {
    return JSON.parse(fromBase64Url(payload));
  } catch {
    return null;
  }
}

export function requestLink(origin: string, req: ApprovalRequest): string {
  return `${origin}${REQUEST_PATH}#${REQUEST_KEY}=${toBase64Url(JSON.stringify(req))}`;
}

export function replyLink(origin: string, reply: RunApproval): string {
  return `${origin}${REPLY_PATH}#${REPLY_KEY}=${toBase64Url(JSON.stringify(reply))}`;
}

/** Whether a URL fragment carries a signed reply (so the payroll page can read it and clear it). */
export function hasReply(hash: string): boolean {
  return new URLSearchParams(hash.replace(/^#/, "")).has(REPLY_KEY);
}

/** A signed reply from a link, a fragment or a pasted payload; null when it isn't one. Its signature is checked later. */
export function readReply(input: string): RunApproval | null {
  const v = decodeJson(payloadFrom(input, REPLY_KEY));
  return isReply(v) ? v : null;
}

export type ReadRequest =
  | { ok: true; request: ApprovalRequest; lines: ApprovalLine[] | null }
  | { ok: false; message: string };

/**
 * A request from its link. With lines, they must hash to the run's own lines
 * and add up to its total and count, or the link was changed after it was made.
 */
export function readRequest(input: string): ReadRequest {
  const v = decodeJson(payloadFrom(input, REQUEST_KEY)) as Partial<ApprovalRequest> | null;
  if (!v || v.v !== 1 || !isRunSummary(v.run)) {
    return { ok: false, message: "This approval link is incomplete. Ask for the link again." };
  }
  const request = { v: 1 as const, run: v.run };
  if (v.lines === undefined) return { ok: true, request, lines: null };
  const lines = v.lines;
  const changed = { ok: false as const, message: "This link was changed after it was made. Ask for a new one." };
  if (!Array.isArray(lines) || !lines.every(isLine) || typeof v.salt !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(v.salt)) {
    return changed;
  }
  try {
    if (
      lines.length !== v.run.people ||
      runTotal(lines).toString() !== v.run.total ||
      linesHash(lines, v.salt as Hex).toLowerCase() !== v.run.lines.toLowerCase()
    ) {
      return changed;
    }
  } catch {
    return changed;
  }
  return { ok: true, request: { ...request, lines, salt: v.salt as Hex }, lines };
}

// ------------------------------------------------------------------ shapes

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number) => typeof v === "string" && v.length <= max;
const digits = (v: unknown) => typeof v === "string" && /^\d{1,78}$/.test(v);
const addr = (v: unknown) => typeof v === "string" && isAddress(v, { strict: false });
const int = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;

export function isRunSummary(v: unknown): v is RunSummary {
  return (
    isObj(v) &&
    str(v.id, 100) &&
    (v.id as string).length > 0 &&
    str(v.title, 200) &&
    addr(v.payer) &&
    int(v.chainId, 1, Number.MAX_SAFE_INTEGER) &&
    addr(v.vault) &&
    addr(v.asset) &&
    digits(v.total) &&
    int(v.people, 1, MAX_PEOPLE) &&
    str(v.schedule, 100) &&
    typeof v.payday === "string" &&
    (v.payday === "" || /^\d{4}-\d{2}-\d{2}$/.test(v.payday)) &&
    typeof v.lines === "string" &&
    /^0x[0-9a-fA-F]{64}$/.test(v.lines)
  );
}

function isLine(v: unknown): v is ApprovalLine {
  return (
    isObj(v) &&
    str(v.name, 200) &&
    (v.kind === "gloam" || v.kind === "link") &&
    str(v.recipient, 4_000) &&
    digits(v.amount) &&
    (v.payName === undefined || (typeof v.payName === "string" && NAME_RE.test(v.payName))) &&
    (v.note === undefined || str(v.note, 400))
  );
}

export function isReply(v: unknown): v is RunApproval {
  return (
    isObj(v) &&
    v.v === 1 &&
    isRunSummary(v.run) &&
    (v.decision === "approve" || v.decision === "reject") &&
    typeof v.reason === "string" &&
    v.reason === cleanReason(v.reason) &&
    (v.decision === "reject" || v.reason === "") &&
    addr(v.approver) &&
    int(v.signedAt, 0, 1e11) &&
    int(v.expiresAt, 0, 1e11) &&
    typeof v.signature === "string" &&
    /^0x[0-9a-fA-F]+$/.test(v.signature) &&
    v.signature.length <= MAX_SIGNATURE_HEX
  );
}
