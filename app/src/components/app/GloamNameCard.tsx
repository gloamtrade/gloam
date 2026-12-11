"use client";

/**
 * "Your name" on Receive: get a short name (@duke) that pays this Gloam address,
 * or see the one this browser already has (lib/gloamNames, contracts/src/GloamNames.sol).
 *
 * Names live in one registry on Robinhood Chain mainnet and are paid per year in
 * $GLOAM, which goes to the treasury. Getting one is two wallet steps on
 * Robinhood Chain: approve the exact price, then register. The name points at
 * the key inside this Gloam address; the wallet that pays becomes its holder,
 * the only one who can re-point it. When this address is post-quantum (gloamr2)
 * and GloamNamesPQ is live, the holder adds its ML-KEM-768 half in one more
 * wallet step, and the name then pays the gloamr2 address. Hidden until the
 * registry is deployed, and in the recording demo.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { motion, useReducedMotion } from "framer-motion";
import { erc20Abi, parseEther, zeroAddress, type Hex } from "viem";
import { displayAmount } from "@/lib/amountShort";
import { useSendTransaction, useWriteContract } from "wagmi";
import { buildEthToGloamSwap, ethWithBuffer, quoteCall } from "@/lib/ethForGloam";
import { useAppAccount, useDemo } from "@/lib/demo";
import { useNetwork } from "./NetworkProvider";
import { getNetwork } from "@/lib/networks";
import { publicClientFor } from "@/lib/rhClient";
import { GLOAM_TOKEN } from "@/lib/buybacks";
import { classicAddress, receiveTagMlkemKey, receiveTagPoint } from "@/lib/receiveTag";
import { walletErrorForPeople } from "@/lib/walletErrors";
import { lookupGloamName, readGloamName } from "@/hooks/useGloamName";
import { BusyLabel } from "@/components/ui/Spinner";
import { SuccessModal } from "./SuccessModal";
import { Select } from "@/components/ui/Select";
import { useLocalShieldNotes } from "@/hooks/useLocalShieldNotes";
import { isUnsecuredClaim } from "@/lib/claimSweep";
import { NAMES_REGISTRAR_ADDRESS, NAME_CLAIM_CHAIN_ID, noteForPrice, waitForNameClaim } from "@/lib/nameClaim";
import { movedToPq } from "@/lib/pqVaults";
import { CLAIM_MAYBE_SENT, pickClaimNote, runPrivateNameClaim } from "@/lib/nameClaimRun";
import {
  GLOAM_NAMES_ADDRESS,
  GLOAM_NAMES_CHAIN_ID,
  NAMES_PQ_ADDRESS,
  NAME_GRACE_SECONDS,
  NAME_YEARS,
  forgetMyName,
  gloamAmount,
  gloamNamesAbi,
  gloamNamesPQAbi,
  isValidName,
  loadMyNames,
  nameDate,
  nameExpired,
  nameFromClaimInput,
  isBlockedName,
  nameProblem,
  rememberMyName,
  type NameRecord,
} from "@/lib/gloamNames";
import { signInTo } from "@/lib/embeddedWallet";
import { namesAnyChainOn } from "@/lib/namesAnyChain";
import { NameFromAnyChain, PendingNameQuote } from "./NameFromAnyChain";

type Check =
  | { status: "idle" }
  /** `balance` is the connected wallet's $GLOAM on Robinhood Chain, null with no wallet. */
  /**
   * `balance` is the connected wallet's $GLOAM on Robinhood Chain, null with no wallet.
   * When it falls short, `ethQuote` is what the pool asks in ETH for the rest and
   * `ethBalance` the wallet's ETH, for paying with ETH; both null otherwise.
   */
  | { status: "free"; key: string; price: bigint; balance: bigint | null; ethQuote: bigint | null; ethBalance: bigint | null }
  | { status: "yours"; key: string; record: NameRecord }
  | { status: "taken"; key: string }
  | { status: "error"; key: string };

const rh = () => publicClientFor(getNetwork("robinhood-mainnet"));

/** ETH kept back for the swap, approval and registration gas when paying with ETH. */
const GAS_RESERVE = parseEther("0.0002");
/** ETH as a short figure: 0.002958 -> 0.003. */
/** ETH on screen: two places, cut down (lib/amountShort), like every amount. */
const ethShort = (wei: bigint) => displayAmount(wei, 18);

/** `tag` is this account's Gloam address, gloamr2 or gloamr1: names match on its P-256 key. */
export function GloamNameCard({ tag }: { tag: string }) {
  const demo = useDemo();
  const { isConnected } = useAppAccount();
  // signed out, the browser's names stay out of sight (the next person here isn't you)
  if (!GLOAM_NAMES_ADDRESS || demo || !isConnected) return null;
  return <NameCard tag={tag} registry={GLOAM_NAMES_ADDRESS} />;
}

function NameCard({ tag, registry }: { tag: string; registry: `0x${string}` }) {
  /** The gloamr1 form of this address: what a name's registry record is matched against. */
  const classic = classicAddress(tag) ?? tag;
  /** This address's ML-KEM-768 key, when it is post-quantum: what GloamNamesPQ stores for a name. */
  const pqKey = receiveTagMlkemKey(tag);
  const { address, isConnected } = useAppAccount();
  const { network, setNetworkKey } = useNetwork();
  const { writeContractAsync } = useWriteContract();
  const { sendTransactionAsync } = useSendTransaction();
  const onRh = network.chainId === GLOAM_NAMES_CHAIN_ID;

  const [mine, setMine] = useState<NameRecord | null>(null);
  /** When `mine` was read, unix seconds: expiry is judged against it, not the clock at render. */
  const [readAt, setReadAt] = useState(0);
  const [mineLoaded, setMineLoaded] = useState(false);
  const [draft, setDraft] = useState("");
  const [years, setYears] = useState<number>(1);
  const [check, setCheck] = useState<Check>({ status: "idle" });
  const [busy, setBusy] = useState<string | null>(null);
  /** Where getting a name is: step 1 approve, step 2 register (1 of 1 when no approval is needed). */
  const [progress, setProgress] = useState<{ step: number; of: number; text: string } | null>(null);
  /** The name just bought, shown in the success dialog. */
  const [won, setWon] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const still = Boolean(useReducedMotion());
  const [copied, setCopied] = useState(false);
  const [refresh, setRefresh] = useState(0);

  // A private claim (lib/nameClaim): $GLOAM from the private balance in the Robinhood Chain vault.
  const rhNet = getNetwork("robinhood-mainnet");
  const { open } = useLocalShieldNotes(address);
  const privateGloam = useMemo(
    () =>
      open.filter(
        (n) =>
          n.chainId === rhNet.chainId &&
          rhNet.pool != null &&
          n.pool.toLowerCase() === rhNet.pool.toLowerCase() &&
          n.asset.toLowerCase() === GLOAM_TOKEN.toLowerCase() &&
          n.bound &&
          (!n.scheme || n.scheme === "poseidon") &&
          !isUnsecuredClaim(n)
      ),
    [open, rhNet.chainId, rhNet.pool]
  );
  // the vault's cash-out fee: a private claim spends a note sized for the price after it
  const [feeBps, setFeeBps] = useState<number | null>(null);
  useEffect(() => {
    if (!NAMES_REGISTRAR_ADDRESS || !rhNet.pool) return;
    let stale = false;
    void rh()
      .readContract({
        address: rhNet.pool,
        abi: [{ type: "function", name: "withdrawFeeBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] }] as const,
        functionName: "withdrawFeeBps",
      })
      .then((v) => {
        if (!stale) setFeeBps(Number(v));
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [rhNet.pool]);
  /** Set the moment a wallet action starts, so a second click in the same tick does nothing. */
  const working = useRef(false);

  const name = nameFromClaimInput(draft);
  const problem = nameProblem(name);
  const checkKey = `${name}:${years}:${address ?? ""}:${refresh}`;

  // The name this browser has: the newest saved one that still pays this address, or
  // is held by the connected wallet. A saved name now held by someone else is dropped;
  // one that could not be read is kept and read again shortly, never dropped.
  useEffect(() => {
    let stale = false;
    let retry = 0;
    void (async () => {
      let failed = false;
      for (const n of loadMyNames()) {
        const record = await lookupGloamName(n);
        if (stale) return;
        if (record === "failed") {
          failed = true;
          continue;
        }
        const held = Boolean(record && address && record.holder.toLowerCase() === address.toLowerCase());
        if (record && (record.classicTag === classic || held)) {
          setMine(record);
          setReadAt(Date.now() / 1000);
          setMineLoaded(true);
          return;
        }
        // without a wallet there is no telling whose it is now: keep it
        if (record && !address) continue;
        forgetMyName(n);
      }
      if (stale) return;
      if (failed) {
        retry = window.setTimeout(() => setRefresh((x) => x + 1), 3000);
        return;
      }
      setMine(null);
      setMineLoaded(true);
    })();
    return () => {
      stale = true;
      window.clearTimeout(retry);
    };
  }, [refresh, classic, address]);

  // Whether the typed name is free, and what it costs for the years picked.
  useEffect(() => {
    if (!isValidName(name) || isBlockedName(name)) return;
    let stale = false;
    const key = checkKey;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const record = await lookupGloamName(name);
          if (stale) return;
          if (record === "failed") throw new Error("read failed");
          if (record) {
            if (address && record.holder.toLowerCase() === address.toLowerCase()) {
              // A name typed here that this wallet holds is this browser's, even when it pays an earlier
              // Gloam address (another device, cleared storage, a new key): the card then offers to point it here.
              rememberMyName(record.name);
              setMine(record);
              setReadAt(Date.now() / 1000);
              setDraft("");
              setCheck({ status: "yours", key, record });
            } else {
              setCheck({ status: "taken", key });
            }
            return;
          }
          const client = rh();
          const [free, price, balance] = await Promise.all([
            client.readContract({
              address: registry,
              abi: gloamNamesAbi,
              functionName: "available",
              args: [name, address ?? zeroAddress],
            }),
            client.readContract({
              address: registry,
              abi: gloamNamesAbi,
              functionName: "priceOf",
              args: [name, BigInt(years)],
            }),
            address
              ? client.readContract({ address: GLOAM_TOKEN, abi: erc20Abi, functionName: "balanceOf", args: [address] })
              : Promise.resolve(null),
          ]);
          if (stale) return;
          if (!free) {
            setCheck({ status: "taken", key });
            return;
          }
          // short of $GLOAM: what the rest would cost in ETH, and whether the wallet has it
          let ethQuote: bigint | null = null;
          let ethBalance: bigint | null = null;
          if (address && balance !== null && balance < price) {
            [ethQuote, ethBalance] = await Promise.all([
              client
                .simulateContract({ ...quoteCall(price - balance), account: address })
                .then((r) => r.result[0])
                .catch(() => null),
              client.getBalance({ address }).catch(() => null),
            ]);
            if (stale) return;
          }
          setCheck({ status: "free", key, price, balance, ethQuote, ethBalance });
        } catch {
          if (!stale) setCheck({ status: "error", key });
        }
      })();
    }, 350);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [name, years, address, registry, classic, checkKey]);

  /** The check for exactly what is typed now; null while it is still being read. */
  const current = check.status !== "idle" && check.key === checkKey ? check : null;

  async function waitFor(hash: Hex) {
    const receipt = await rh().waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error("The transaction did not go through. Nothing was paid.");
  }

  /**
   * Whether the registry needs an approval for `amount` $GLOAM first. Throws
   * when the wallet holds too little, before any wallet prompt.
   */
  async function needsApproval(amount: bigint): Promise<boolean> {
    if (!address || amount === 0n) return false;
    const client = rh();
    const [balance, allowance] = await Promise.all([
      client.readContract({ address: GLOAM_TOKEN, abi: erc20Abi, functionName: "balanceOf", args: [address] }),
      client.readContract({ address: GLOAM_TOKEN, abi: erc20Abi, functionName: "allowance", args: [address, registry] }),
    ]);
    if (balance < amount) {
      throw new Error(
        `This takes ${gloamAmount(amount)} $GLOAM on Robinhood Chain, and this wallet has ${gloamAmount(balance)}.`
      );
    }
    return allowance < amount;
  }

  /** Approve exactly `amount` $GLOAM for the registry and wait for it. */
  async function approve(amount: bigint) {
    await waitFor(
      await writeContractAsync({
        address: GLOAM_TOKEN,
        abi: erc20Abi,
        functionName: "approve",
        args: [registry, amount],
        account: address,
        chainId: GLOAM_NAMES_CHAIN_ID,
      })
    );
  }

  /** Approve exactly `amount` $GLOAM for the registry when the allowance is short. */
  async function approveIfNeeded(amount: bigint) {
    if (!(await needsApproval(amount))) return;
    setBusy("Approving $GLOAM…");
    await approve(amount);
  }

  async function run(label: string, work: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setError(null);
    setBusy((b) => b ?? `${label}…`);
    try {
      await work();
    } catch (e) {
      setError(
        e instanceof Error && /\$GLOAM|ETH on Robinhood Chain/.test(e.message)
          ? e.message
          : walletErrorForPeople(e, `${label} didn't go through. Try again.`)
      );
    } finally {
      working.current = false;
      setBusy(null);
      setProgress(null);
      // read everything again: the name, the price, the balance
      setRefresh((n) => n + 1);
    }
  }

  /**
   * Get the name. With `withEth`, first buy the $GLOAM the wallet is short of with
   * ETH (lib/ethForGloam), then approve and register as usual.
   */
  function getName(price: bigint, withEth = false) {
    const point = receiveTagPoint(tag);
    if (!address || !point || busy || working.current) return;
    const payer = address;
    // what was on screen when the button was pressed, whatever happens to the input after
    const wanted = name;
    const span = years;
    setBusy(`Getting @${wanted}…`);
    void run("Getting the name", async () => {
      // the price the button showed is the price paid: stop if it moved since
      const now = await rh().readContract({
        address: registry,
        abi: gloamNamesAbi,
        functionName: "priceOf",
        args: [wanted, BigInt(span)],
      });
      if (now !== price) throw new Error(`The price of @${wanted} just changed to ${gloamAmount(now)} $GLOAM. Check it and try again.`);
      const client = rh();
      const [held, allowance] = await Promise.all([
        client.readContract({ address: GLOAM_TOKEN, abi: erc20Abi, functionName: "balanceOf", args: [payer] }),
        client.readContract({ address: GLOAM_TOKEN, abi: erc20Abi, functionName: "allowance", args: [payer, registry] }),
      ]);
      const need = withEth && held < price ? price - held : 0n;
      const approving = allowance < price;
      const of = (need > 0n ? 1 : 0) + (approving ? 1 : 0) + 1;
      let step = 0;
      if (need > 0n) {
        // a fresh quote, the buffer on top, and enough ETH left for gas
        const quote = (await client.simulateContract({ ...quoteCall(need), account: payer })).result[0];
        const ethIn = ethWithBuffer(quote);
        const eth = await client.getBalance({ address: payer });
        if (eth < ethIn + GAS_RESERVE) {
          throw new Error(`This takes about ${ethShort(ethIn + GAS_RESERVE)} ETH on Robinhood Chain, and this wallet has ${ethShort(eth)}.`);
        }
        setProgress({ step: ++step, of, text: `Swap ${ethShort(ethIn)} ETH for ${gloamAmount(need)} $GLOAM` });
        const deadline = BigInt(Math.floor(Date.now() / 1000) + 1200);
        const swap = buildEthToGloamSwap(ethIn, need, deadline);
        await waitFor(
          await sendTransactionAsync({ account: payer, to: swap.to, data: swap.data, value: swap.value, chainId: GLOAM_NAMES_CHAIN_ID })
        );
      }
      if (approving) {
        // throws before any prompt if the wallet still holds too little
        await needsApproval(price);
        setProgress({ step: ++step, of, text: `Approve ${gloamAmount(price)} $GLOAM in your wallet` });
        await approve(price);
      }
      if (!approving) await needsApproval(price);
      setProgress({ step: of, of, text: `Confirm @${wanted} in your wallet` });
      const hash = await writeContractAsync({
        account: payer,
        address: registry,
        abi: gloamNamesAbi,
        functionName: "register",
        args: [wanted, point.x, point.y, payer, BigInt(span)],
        chainId: GLOAM_NAMES_CHAIN_ID,
      });
      setProgress({ step: of, of, text: `Saving @${wanted} on Robinhood Chain…` });
      try {
        await waitFor(hash);
      } catch (e) {
        // the wait can fail after the name is already saved: believe the chain, not the wait
        const record = await readGloamName(wanted);
        if (!(record && record.classicTag === classic)) throw e;
      }
      rememberMyName(wanted);
      setDraft("");
      setCopied(false);
      setWon(wanted);
    });
  }

  /** Get the name with $GLOAM from the private balance: no wallet pays, and none switches network. */
  function getNamePrivately(price: bigint) {
    const point = receiveTagPoint(tag);
    if (!address || !point || busy || working.current || feeBps === null) return;
    const wanted = name;
    const span = years;
    setBusy(`Getting @${wanted}…`);
    void run("Getting the name", async () => {
      try {
        const { refunded } = await runPrivateNameClaim({
          notes: privateGloam,
          claim: { name: wanted, keyX: point.x, keyY: point.y, holder: address, years: span },
          price,
          feeBps,
          owner: address,
          onStatus: (text) => setProgress({ step: 1, of: 1, text }),
        });
        // the refund note is the note less 1%: the vault's cash-out fee, the rest to the treasury
        if (refunded) throw new Error("The claim couldn't finish, so the money went back to your private balance, less 1% in fees.");
      } catch (e) {
        if (!(e instanceof Error && e.message === CLAIM_MAYBE_SENT)) throw e;
        // how it ended wasn't heard: the registry says whether the name landed
        setProgress({ step: 1, of: 1, text: `Checking Robinhood Chain for @${wanted}…` });
        if (!(await waitForNameClaim(readGloamName, wanted, classic))) {
          throw new Error(
            `We can't see @${wanted} on Robinhood Chain yet. The claim may still land, so check back in a few minutes. Your money is safe in the vault either way.`
          );
        }
      }
      rememberMyName(wanted);
      setDraft("");
      setCopied(false);
      setWon(wanted);
    });
  }

  async function copyName(n: string) {
    try {
      await navigator.clipboard.writeText(`@${n}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Could not copy your name.");
    }
  }

  // One dialog for both views, so it stays put while the card turns into the new name under it.
  const successDialog = (
    <SuccessModal
      open={Boolean(won)}
      title="Your name is live"
      amount={won ? <NameReveal name={won} still={still} /> : null}
      body={
        <>
          People can now pay <span className="text-foreground">@{won}</span> privately on Gloam.
          {mine?.name === won && <span className="mt-1 block">Yours until {nameDate(mine.expires)}.</span>}
        </>
      }
      primaryLabel={copied ? "Copied" : `Copy @${won ?? ""}`}
      onPrimary={() => won && void copyName(won)}
      onClose={() => setWon(null)}
    />
  );

  /** A soft rise when the card changes between getting a name and showing it. */
  const enter = still
    ? {}
    : {
        initial: { opacity: 0, y: 6 },
        animate: { opacity: 1, y: 0 },
        transition: { duration: 0.32, ease: [0.22, 1, 0.36, 1] as const },
      };

  function renew(record: NameRecord) {
    void run("Renewing", async () => {
      const price = await rh().readContract({
        address: registry,
        abi: gloamNamesAbi,
        functionName: "priceOf",
        args: [record.name, 1n],
      });
      await approveIfNeeded(price);
      setBusy(`Renewing @${record.name}…`);
      await waitFor(
        await writeContractAsync({
          address: registry,
          abi: gloamNamesAbi,
          functionName: "renew",
          args: [record.name, 1n],
          account: address,
          chainId: GLOAM_NAMES_CHAIN_ID,
        })
      );
    });
  }

  function pointHere(record: NameRecord) {
    const point = receiveTagPoint(tag);
    if (!point) return;
    void run("Updating the name", async () => {
      setBusy(`Pointing @${record.name} at this address…`);
      await waitFor(
        await writeContractAsync({
          address: registry,
          abi: gloamNamesAbi,
          functionName: "setKey",
          args: [record.name, point.x, point.y],
          account: address,
          chainId: GLOAM_NAMES_CHAIN_ID,
        })
      );
    });
  }

  /** Add this address's ML-KEM-768 key to the name, so it pays the post-quantum address. */
  function addPqKey(record: NameRecord) {
    const pq = NAMES_PQ_ADDRESS;
    if (!pq || !pqKey) return;
    void run("Updating the name", async () => {
      setBusy(`Adding the post-quantum key to @${record.name}…`);
      await waitFor(
        await writeContractAsync({
          address: pq,
          abi: gloamNamesPQAbi,
          functionName: "setPQKey",
          args: [record.name, pqKey],
          account: address,
          chainId: GLOAM_NAMES_CHAIN_ID,
        })
      );
    });
  }

  const walletStep = !isConnected ? (
    <p className="mt-2 text-[12.5px] leading-relaxed text-mute">{signInTo("continue")}</p>
  ) : !onRh ? (
    <button type="button" onClick={() => setNetworkKey("robinhood-mainnet")} className="btn btn-ghost mt-3">
      Switch to Robinhood Chain
    </button>
  ) : null;

  if (!mineLoaded) return null;

  if (mine) {
    const expired = nameExpired(mine, readAt);
    const soon = !expired && mine.expires - readAt < NAME_GRACE_SECONDS;
    const elsewhere = mine.classicTag !== classic;
    const holder = address?.toLowerCase() === mine.holder.toLowerCase();
    // the name pays this key but not yet its post-quantum address (or an older ML-KEM key)
    const pqStep = Boolean(NAMES_PQ_ADDRESS && pqKey && !elsewhere && !expired && holder && mine.tag !== tag);
    return (
      <>
        {successDialog}
        <motion.div key={`mine:${mine.name}`} {...enter} className="mt-3 rounded-[16px] border border-line p-[16px]">
          <div className="flex items-center justify-between gap-3">
            <p className="text-[20px] font-light leading-tight tracking-[-0.01em] text-foreground">@{mine.name}</p>
            <button
              type="button"
              onClick={() => void copyName(mine.name)}
              aria-live="polite"
              className="btn btn-ghost btn-sm"
            >
              {copied && !won ? "Copied" : "Copy name"}
            </button>
          </div>
          <p className="mt-1 text-[12.5px] leading-relaxed text-mute">
            {expired
              ? `Expired ${nameDate(mine.expires)}. Renew by ${nameDate(mine.expires + NAME_GRACE_SECONDS)} to keep it.`
              : `Yours until ${nameDate(mine.expires)}.`}
          </p>
          {elsewhere && (
            <p className="mt-2 text-[12.5px] leading-relaxed text-mute">
              It pays your earlier address, which still opens here.
            </p>
          )}
          {pqStep && (
            <p className="mt-2 text-[12.5px] leading-relaxed text-mute">
              Add your address&apos;s post-quantum key, so payments to @{mine.name} are sealed twice.
            </p>
          )}
          {(expired || soon || elsewhere || pqStep) &&
            (walletStep ?? (
              <div className="mt-3 flex flex-wrap gap-2">
                {(expired || soon) && (
                  <button type="button" disabled={Boolean(busy)} onClick={() => renew(mine)} className="btn btn-ink">
                    Renew for a year
                  </button>
                )}
                {elsewhere && holder && !expired && (
                  <button type="button" disabled={Boolean(busy)} onClick={() => pointHere(mine)} className="btn btn-ghost">
                    Point it at this address
                  </button>
                )}
                {pqStep && (
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => addPqKey(mine)}
                    className={expired || soon ? "btn btn-ghost" : "btn btn-ink"}
                  >
                    {mine.tag === mine.classicTag ? "Add post-quantum key" : "Update post-quantum key"}
                  </button>
                )}
              </div>
            ))}
          {busy && (
            <p aria-live="polite" className="mt-2 text-[12.5px] text-mute">
              {busy}
            </p>
          )}
          {error && (
            <p role="alert" className="mt-2 text-[12.5px] leading-relaxed text-danger">
              {error}
            </p>
          )}
        </motion.div>
      </>
    );
  }

  const short = current?.status === "free" && current.balance !== null && current.balance < current.price;
  // a private claim needs one private note that covers the price after the vault's fee
  const privateOk =
    Boolean(NAMES_REGISTRAR_ADDRESS && address) &&
    !movedToPq(NAME_CLAIM_CHAIN_ID) &&
    current?.status === "free" &&
    feeBps !== null &&
    pickClaimNote(privateGloam, noteForPrice(current.price, feeBps)) !== null;
  /** Short of $GLOAM, no private note to use, but the wallet holds enough ETH to buy the rest and pay the gas. */
  const ethOk =
    !privateOk &&
    short &&
    current?.status === "free" &&
    current.ethQuote !== null &&
    current.ethBalance !== null &&
    current.ethBalance >= ethWithBuffer(current.ethQuote) + GAS_RESERVE;

  // names from any chain (lib/namesAnyChain): off unless the flag is on, and only on a mainnet with a payment board
  const anyChain = namesAnyChainOn() && !onRh && !network.testnet && Boolean(network.payMemo);
  return (
    <>
      {successDialog}
      {namesAnyChainOn() && (
        <PendingNameQuote
          onLanded={(n) => {
            rememberMyName(n);
            setRefresh((x) => x + 1);
          }}
        />
      )}
      <motion.div key="get" {...enter} className="mt-3 rounded-[16px] border border-line p-[16px]">
        <label htmlFor="gloam-name" className="text-[14px] text-foreground">
          Get a name
        </label>
        <p className="mt-0.5 text-[12.5px] leading-relaxed text-mute">People can pay @name instead of this address.</p>
        {/* one box: the name, and how long, in a dropdown at its end */}
        <div className="gl-inputcard mt-3 flex items-center gap-1 rounded-[14px] py-1.5 pl-3.5 pr-1.5">
          <span className="text-[15px] text-mute">@</span>
          <input
            id="gloam-name"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            disabled={Boolean(busy)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={21}
            placeholder="yourname"
            className="h-10 min-w-0 flex-1 bg-transparent text-[15px] text-foreground outline-none! placeholder:text-faint"
          />
          <Select
            variant="pill"
            align="end"
            className="shrink-0"
            label="How long"
            value={years}
            disabled={Boolean(busy)}
            onChange={(v) => setYears(v)}
            options={NAME_YEARS.map((y) => ({ value: y, label: y === 1 ? "1 year" : `${y} years` }))}
          />
        </div>
        {problem ? (
          <p role="alert" className="mt-2 text-[12.5px] text-danger">
            {problem}
          </p>
        ) : current?.status === "taken" ? (
          <p role="alert" className="mt-2 text-[12.5px] text-danger">
            @{name} is taken.
          </p>
        ) : current?.status === "error" ? (
          <p role="alert" className="mt-2 text-[12.5px] text-danger">
            Could not check that name. Try again in a moment.
          </p>
        ) : null}

        {isValidName(name) && !isBlockedName(name) && current?.status !== "taken" && (
          <>
            {privateOk && current?.status === "free" && (
              <button
                type="button"
                disabled={Boolean(busy)}
                aria-busy={Boolean(busy)}
                onClick={() => getNamePrivately(current.price)}
                className="btn btn-ink mt-3"
              >
                <BusyLabel busy={Boolean(busy)} busyText={busy ? "Getting your name" : undefined}>
                  {`Get @${name} privately · ${gloamAmount(current.price)} $GLOAM`}
                </BusyLabel>
              </button>
            )}
            {/* from the wallet: the only way without a private balance, a quieter second one with it */}
            {!(privateOk && short) &&
              (walletStep ?? (
                <button
                  type="button"
                  disabled={current?.status !== "free" || short || Boolean(busy)}
                  aria-busy={Boolean(busy) && !privateOk}
                  onClick={() => current?.status === "free" && getName(current.price)}
                  className={`btn mt-3 ${privateOk ? "btn-ghost ml-2" : "btn-ink"}`}
                >
                  <BusyLabel busy={Boolean(busy) && !privateOk} busyText={busy ? "Getting your name" : undefined}>
                    {current?.status === "free"
                      ? privateOk
                        ? "Pay from wallet"
                        : `Get @${name} · ${gloamAmount(current.price)} $GLOAM`
                      : "Checking…"}
                  </BusyLabel>
                </button>
              ))}
            {short && !privateOk && current?.status === "free" && !busy && !ethOk && (
              <p role="alert" className="mt-2 text-[12.5px] leading-relaxed text-danger">
                This takes {gloamAmount(current.price)} $GLOAM on Robinhood Chain, and this wallet has{" "}
                {gloamAmount(current.balance ?? 0n)}.{" "}
                <Link href="/token" className="underline underline-offset-2">
                  Get $GLOAM
                </Link>
              </p>
            )}
            {ethOk && current?.status === "free" && current.ethQuote !== null && !busy && !walletStep && (
              <>
                <p className="mt-2 text-[12.5px] leading-relaxed text-mute">
                  This wallet has {gloamAmount(current.balance ?? 0n)} $GLOAM. You can pay with ETH instead.
                </p>
                <button type="button" onClick={() => getName(current.price, true)} className="btn btn-ghost mt-2">
                  Pay with ETH · about {ethShort(ethWithBuffer(current.ethQuote))} ETH
                </button>
              </>
            )}
            {progress && (
              <div aria-live="polite" className="mt-3 flex items-center gap-2.5 text-[12.5px] text-mute">
                {progress.of > 1 && (
                  <span className="flex gap-1" aria-hidden>
                    {Array.from({ length: progress.of }, (_, i) => i + 1).map((s) => (
                      <span
                        key={s}
                        className={`h-1 w-5 rounded-full transition-colors duration-300 ${
                          s <= progress.step ? "bg-sealed" : "bg-line"
                        }`}
                      />
                    ))}
                  </span>
                )}
                <span>
                  {progress.of > 1 && (
                    <span className="sr-only">
                      Step {progress.step} of {progress.of}.{" "}
                    </span>
                  )}
                  {progress.text}
                </span>
              </div>
            )}
            {error && (
              <p role="alert" className="mt-2 text-[12.5px] leading-relaxed text-danger">
                {error}{" "}
                {error.includes("$GLOAM on Robinhood Chain") && (
                  <Link href="/token" className="underline underline-offset-2">
                    Get $GLOAM
                  </Link>
                )}
              </p>
            )}
            {anyChain && current?.status === "free" && !busy && (
              <NameFromAnyChain name={name} years={years} tag={tag} holder={address} network={network} />
            )}
            <p className="mt-3 text-[12px] leading-relaxed text-mute">
              {privateOk
                ? "Paid from your private balance, so no wallet shows up paying. Your connected wallet holds the name, and that is public."
                : "Payments to your name stay private. The wallet that pays for it is public."}
            </p>
          </>
        )}
      </motion.div>
    </>
  );
}

/** The new name, letter by letter: each rises out of a blur. Still under reduced motion. */
function NameReveal({ name, still }: { name: string; still: boolean }) {
  const chars = ["@", ...name];
  return (
    <span aria-label={`@${name}`} className="inline-flex" style={name.length > 12 ? { fontSize: "0.72em" } : undefined}>
      {chars.map((c, i) => (
        <motion.span
          key={i}
          aria-hidden
          className="inline-block"
          initial={still ? false : { opacity: 0, y: 14, filter: "blur(6px)" }}
          animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
          transition={{ delay: 0.22 + i * 0.045, type: "spring", stiffness: 380, damping: 26 }}
        >
          {c}
        </motion.span>
      ))}
    </span>
  );
}
