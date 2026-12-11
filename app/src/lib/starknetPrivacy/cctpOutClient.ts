/**
 * A cash out from Starknet to another chain, in the browser
 * (lib/starknetPrivacy/cctpOut says the whole transaction and what is public):
 * screen the recipient (an EVM one at /api/screen, a Solana one in Gloam's look
 * at it, /api/starknet/cctp/solana-recipient), pick the next
 * unused one-time account, prove the cash out to it, sign that
 * account's burn once the proof is made, hand both to Gloam's relay
 * (/api/starknet/cctp/burn), then follow Circle's signature and its delivery
 * on the destination chain (/api/starknet/cctp/message?domain=25).
 *
 * Nothing needs keeping on this device: the withdrawal and the burn land
 * together or not at all, and Circle delivers on its own once it has signed.
 */
import { Account, OutsideExecutionVersion, num, outsideExecution, stark, type Call } from "starknet";
import { SCREEN_BLOCKED_MESSAGE } from "@/lib/screening";
import { screenWallets } from "@/lib/screeningClient";
import { hexToBytes, starknetCctp, type CctpSource } from "./cctp";
import type { CctpInfo } from "./cctpClient";
import { cashOutToChainCosts, forwardHook, oneTimeCalls, oneTimeKeys, type ForwardFee, type OneTimeKeys } from "./cctpOut";
import type { SolanaRecipientState } from "./cctpOutSolana";
import type { StarknetToken } from "./config";
import { StarknetRelayError, readAgainOnStall, type StarknetSession, type StepReporter } from "./session";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Circle's fees for a destination as GET /api/starknet/cctp gives them, or null
 * when it didn't price it. `setup`: to Solana, the fee when Circle also opens
 * the recipient's USDC account.
 */
export function destinationFees(info: Pick<CctpInfo, "destinations">, domain: number, setup = false): { fastBps: number; forward: ForwardFee } | null {
  const d = info.destinations?.find((x) => x.domain === domain);
  const f = setup ? d?.forwardSetup : d?.forward;
  if (!d || d.fastBps === null || !f) return null;
  return { fastBps: d.fastBps, forward: { low: BigInt(f.low), med: BigInt(f.med), high: BigInt(f.high) } };
}

/**
 * A Solana recipient as the burn names it: the wallet's USDC token account,
 * derived here (never taken from a server), and the hook that asks Circle to
 * open it when Gloam's look at Solana says it doesn't exist yet.
 */
export async function solanaBurnRecipient(text: string, origin = ""): Promise<{ recipient: string; hook: Uint8Array | undefined; setup: boolean }> {
  const sol = await import("./cctpOutSolana");
  const owner = sol.solanaAddress(text);
  if (!owner) throw new Error("That isn't an address on Solana.");
  const ata = await sol.solanaUsdcAta(owner);
  const res = await fetch(`${origin}/api/starknet/cctp/solana-recipient`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: owner }),
    cache: "no-store",
  }).catch(() => null);
  const body = (res ? await res.json().catch(() => null) : null) as SolanaRecipientState | { ok: false; error?: { code?: string; message?: string } } | null;
  if (!body || !body.ok) {
    const err = (body as { error?: { code?: string; message?: string } } | null)?.error;
    throw new StarknetRelayError(err?.code ?? "solana_unavailable", err?.message ?? "Solana is slow to answer. Try again.");
  }
  if (body.ata !== ata) throw new StarknetRelayError("solana_recipient", "Gloam's answer about that Solana address didn't match. Nothing was sent.");
  const setup = !body.hasAccount;
  return { recipient: sol.solanaToBytes32(ata), hook: setup ? forwardHook(hexToBytes(sol.solanaToBytes32(owner))) : undefined, setup };
}

/** The node's "contract not found" (starknet.js RpcError code 20). */
const notFound = (e: unknown) => (e as { code?: unknown } | null)?.code === 20;

/** One-time accounts looked up at once: an account with many cash outs behind it waits for a few rounds, not one read each. */
const PROBE_BATCH = 8;

/**
 * How many one-time accounts of a private account were seen deployed, this
 * visit (keyed by its account key, never stored). A deployed account stays
 * deployed, so the next look starts there instead of reading them all again.
 */
const seenDeployed = new Map<bigint, number>();

/**
 * The first one-time account of this private account that isn't deployed yet:
 * each cash out to another chain deploys the one it uses, in the same
 * transaction, so a used one is never picked again and a failed one is.
 * Up to PROBE_BATCH are read at once and decided in index order, so the
 * answer is the same as reading them one by one: the lowest index not
 * deployed, and a node that can't answer for an index before it stops the
 * look (never taken as "not deployed").
 */
export async function nextOneTime(session: Pick<StarknetSession, "keys" | "provider">, limit = 256): Promise<OneTimeKeys> {
  const key = session.keys.accountKey;
  for (let start = Math.min(seenDeployed.get(key) ?? 0, limit); start < limit; start += PROBE_BATCH) {
    const indexes = Array.from({ length: Math.min(PROBE_BATCH, limit - start) }, (_, j) => start + j);
    const looks = await Promise.allSettled(
      indexes.map(async (i) => {
        const k = await oneTimeKeys(key, i);
        try {
          await readAgainOnStall(() => session.provider.getClassHashAt(k.address));
          return null;
        } catch (e) {
          if (notFound(e)) return k;
          throw e;
        }
      })
    );
    for (let j = 0; j < looks.length; j++) {
      const look = looks[j]!;
      if (look.status === "rejected") throw look.reason;
      if (look.value) {
        seenDeployed.set(key, indexes[j]!);
        return look.value;
      }
    }
  }
  throw new Error("No one-time account is left for this private account.");
}

/** How long one look at Circle's answer (through Gloam) is waited on; the route itself gives Circle 10 seconds. */
const LOOK_MS = 12_000;

/** Relay answers that sent nothing and may pass next time: the same proof goes again. */
const AGAIN = new Set(["relay_busy", "upstream_unavailable"]);

/**
 * Cash out `amount` (what is burned) to `recipient` on `dest`. Steps: 0 waiting
 * for Starknet, 1 cashing out, 2 waiting for Circle, 3 arriving on the
 * destination. The Starknet transaction's hash, and whether Circle's delivery
 * was seen before the page stopped waiting (it carries on either way).
 */
export async function cashOutToChain(input: {
  session: StarknetSession;
  token: StarknetToken;
  info: CctpInfo;
  dest: CctpSource;
  recipient: string;
  amount: bigint;
  step: StepReporter;
  origin?: string;
  pollMs?: number;
  waitMs?: number;
}): Promise<{ txHash: string; delivered: boolean; arrives: bigint }> {
  const { session, token, info, dest, step } = input;
  const origin = input.origin ?? "";
  const cctp = starknetCctp(session.cfg.network);
  if (!cctp || !session.cfg.pool) throw new StarknetRelayError("cctp_off", "Cashing out to other networks isn't on here.");
  // On Solana the burn names the wallet's USDC account (opened by Circle when it has none); elsewhere the address itself.
  let recipient = input.recipient;
  let hook: Uint8Array | undefined;
  let setup = false;
  if (dest.kind === "svm") {
    // Gloam's look at the address screens it too: a listed one throws "screened" here, before anything is proved or signed.
    ({ recipient, hook, setup } = await solanaBurnRecipient(input.recipient, origin));
  } else if (!/^0x[0-9a-fA-F]{40}$/.test(input.recipient) || BigInt(input.recipient) === 0n) {
    throw new Error("That isn't an address on " + dest.name + ".");
  } else if (!(await screenWallets([input.recipient], undefined, origin)).allowed) {
    // Screened before anything is proved or signed, as every cash out is; the relay screens it again.
    throw new StarknetRelayError("screened", SCREEN_BLOCKED_MESSAGE);
  }
  const fees = destinationFees(info, dest.domain, setup);
  if (!fees) throw new StarknetRelayError("circle_fee", "The transfer fee for that network isn't available right now. Try again in a minute.");
  const burnFee = BigInt(info.fee);
  const costs = cashOutToChainCosts(input.amount, fees.fastBps, fees.forward, session.feeFor(token)?.amount ?? 0n, burnFee);
  if (!costs) throw new StarknetRelayError("too_small", "That is less than the transfer fee to deliver it.");
  // Looked up while the session reads the relay and the block: the proof needs it, nothing before does.
  const found = nextOneTime(session);
  let oneTime: OneTimeKeys | null = null;
  const calls = oneTimeCalls(cctp, { amount: input.amount, domain: dest.domain, recipient, maxFee: costs.maxFee, relay: session.relayer!, fee: burnFee, hook });

  // The burn is signed once the proof is made, so its window starts when it is sent.
  const send = async (proven: { call: Call; proof: { proofFacts: readonly string[]; data: string } }): Promise<string> => {
    if (!oneTime) throw new Error("No one-time account was picked.");
    const signer = new Account({ provider: session.provider, address: oneTime.address, signer: num.toHex(oneTime.key), cairoVersion: "1" });
    const now = Math.floor(Date.now() / 1000);
    // The one-time account isn't deployed yet, so the SNIP-9 nonce is a fresh random one rather than one asked of it.
    const signed = await signer.getOutsideTransaction({ caller: session.relayer!, execute_after: now - 60, execute_before: now + 600 }, calls, OutsideExecutionVersion.V2, stark.randomAddress());
    const [outside] = outsideExecution.buildExecuteFromOutsideCall(signed);
    const body = JSON.stringify({
      apply: { contractAddress: proven.call.contractAddress, entrypoint: proven.call.entrypoint, calldata: ((proven.call.calldata ?? []) as (string | number | bigint)[]).map((x) => num.toHex(x)) },
      proof: { proofFacts: proven.proof.proofFacts.map((f) => num.toHex(f)), proof: proven.proof.data },
      deploy: oneTime.publicKey,
      outside: { contractAddress: outside!.contractAddress, entrypoint: outside!.entrypoint, calldata: (outside!.calldata as (string | number | bigint)[]).map((x) => num.toHex(x)) },
    });
    for (let tries = 0; ; tries++) {
      const res = await fetch(`${origin}/api/starknet/cctp/burn`, { method: "POST", headers: { "content-type": "application/json" }, body });
      const out = (await res.json().catch(() => ({}))) as { ok?: boolean; txHash?: string; error?: { code?: string; message?: string } };
      if (res.ok && out.ok && out.txHash) return out.txHash;
      const code = out.error?.code ?? "relay_failed";
      if (tries < 3 && AGAIN.has(code)) {
        await sleep((input.pollMs ?? 1_000) * 2 ** (tries + 1));
        continue;
      }
      throw new StarknetRelayError(code, out.error?.message ?? "Gloam's Starknet relay couldn't send it. Try again.");
    }
  };
  const to = found.then((k) => (oneTime = k).address);
  const txHash = await session.cashOut(to, token, input.amount + burnFee, (at, d) => step(at, d), { send });

  // Circle signs the burn and delivers it on the destination: about 15 seconds from the
  // Starknet block to the mint on Base (read 8 Dec 2026), so it is asked often.
  step(2);
  const started = Date.now();
  const waitMs = input.waitMs ?? 10 * 60_000;
  for (let tries = 0; Date.now() - started < waitMs; tries++) {
    if (tries) await sleep(input.pollMs ?? 2_000);
    // One look that hangs is dropped and asked again, never waited on.
    const res = await fetch(`${origin}/api/starknet/cctp/message?domain=25&tx=${encodeURIComponent(txHash)}`, { cache: "no-store", signal: AbortSignal.timeout(LOOK_MS) }).catch(() => null);
    const b = res?.ok ? ((await res.json().catch(() => null)) as { status?: string; forwardState?: string | null } | null) : null;
    if (b?.status !== "complete") continue;
    step(3);
    if (b.forwardState === "COMPLETE") return { txHash, delivered: true, arrives: costs.arrives };
  }
  return { txHash, delivered: false, arrives: costs.arrives };
}
