"use client";

/**
 * Launch a token on Montra, or buy one, from the private balance on Elysium
 * (lib/montraRun). Gloam's launcher is what Montra and the chain see as the
 * creator or the buyer; the tokens, and a little HYPE for gas, go to a fresh
 * wallet the person picks here.
 *
 * A wallet made here exists only in this component: its key is never saved or
 * sent, and it is dropped as soon as the person says they have saved it.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { erc20Abi, formatUnits, getAddress, isAddress, parseUnits, type Address, type Hex } from "viem";
import { useReadContract } from "wagmi";
import { cashOutTargetProblem } from "@/lib/cashOutTarget";
import { depositWallets } from "@/lib/cashOutPrivacy";
import { isUnsecuredClaim } from "@/lib/claimSweep";
import { useAppAccount, useDemo } from "@/lib/demo";
import { freshAddressProblem } from "@/lib/freshWallet";
import {
  MONTRA_CHAIN_ID,
  MONTRA_HOLDERS,
  MONTRA_LAUNCHER_ADDRESS,
  MONTRA_NATIVE,
  isMontraVaultAsset,
  montraContracts,
  montraRouterAbi,
  montraTokenUrl,
  pickMontraRow,
  readMontraPool,
  type MontraPoolRead,
  type MontraRow,
} from "@/lib/montra";
import { runPrivateBuy, runPrivateLaunch } from "@/lib/montraRun";
import { noteForPrice } from "@/lib/nameClaim";
import { ELYSIUM } from "@/lib/elysium";
import { getNetwork } from "@/lib/networks";
import { relayFor } from "@/lib/relay/client";
import { publicClientFor } from "@/lib/rhClient";
import { HASH_SCHEME, assetLabel, formatAssetLabel, parseAssetAmount, shieldPoolAbi, type LocalNote } from "@/lib/shield";
import { amountChars } from "@/lib/amountText";
import { useLocalShieldNotes } from "@/hooks/useLocalShieldNotes";
import { ArrowUpRight } from "@/components/ui/ArrowUpRight";
import { CopyButton } from "@/components/ui/CodeBlock";
import { Select } from "@/components/ui/Select";
import { useNetwork } from "./NetworkProvider";
import { WalletMenu } from "./WalletMenu";

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const GAS_DEFAULT = "0.01";
const GAS_MAX = parseUnits("1", 18);
const SLIPPAGES = [100, 300, 500, 1000] as const;
const WINDOW_LABELS: Record<number, string> = {
  0: "Off",
  5: "5 seconds",
  10: "10 seconds",
  30: "30 seconds",
  60: "1 minute",
  300: "5 minutes",
  900: "15 minutes",
  1800: "30 minutes",
};

const pct = (pips: number) => `${(pips / 10_000).toFixed(2).replace(/\.?0+$/, "")}%`;
const windowLabel = (s: number) => WINDOW_LABELS[s] ?? `${s} seconds`;
const errorText = (e: unknown) => (e instanceof Error && e.message ? e.message : "Something went wrong. Nothing moved.");

type Mode = "launch" | "buy";

/** Nothing while Elysium is off (Montra runs only there). */
export function MontraView() {
  return ELYSIUM ? <MontraScreen /> : null;
}

function MontraScreen() {
  const { address, isConnected } = useAppAccount();
  const { network, setNetworkKey } = useNetwork();
  const demo = useDemo();
  const { open, local } = useLocalShieldNotes(address);
  const elysium = getNetwork("elysium-mainnet");
  const onChain = network.chainId === MONTRA_CHAIN_ID;
  const [mode, setMode] = useState<Mode>("launch");
  const [relayOn, setRelayOn] = useState<boolean | null>(null);

  useEffect(() => {
    let live = true;
    void relayFor(MONTRA_CHAIN_ID).then((r) => {
      if (live) setRelayOn(Boolean(r?.enabled));
    });
    return () => {
      live = false;
    };
  }, []);

  const { data: feeRead } = useReadContract({
    address: elysium.pool ?? undefined,
    abi: shieldPoolAbi,
    functionName: "withdrawFeeBps",
    chainId: MONTRA_CHAIN_ID,
    query: { enabled: onChain && Boolean(elysium.pool) && !demo, refetchInterval: 60_000 },
  });
  const feeBps = typeof feeRead === "number" ? feeRead : null;

  // Notes the launcher can spend: in the Elysium vault, proved the current way, and safely ours.
  const notes = useMemo(
    () =>
      open.filter(
        (n) =>
          n.chainId === MONTRA_CHAIN_ID &&
          elysium.pool != null &&
          n.pool.toLowerCase() === elysium.pool.toLowerCase() &&
          n.bound &&
          (!n.scheme || n.scheme === "poseidon") &&
          !isUnsecuredClaim(n)
      ),
    [open, elysium.pool]
  );
  const deposited = useMemo(() => depositWallets(local, { chainId: MONTRA_CHAIN_ID, pool: elysium.pool }), [local, elysium.pool]);

  if (!MONTRA_LAUNCHER_ADDRESS) return null;

  if (!onChain) {
    return (
      <div className="gl-card max-w-[640px] p-5 sm:p-7">
        <h2 className="t-title">Elysium only</h2>
        <p className="mt-2 text-[14px] leading-relaxed text-soft">Montra runs on Elysium, so this uses your private balance there.</p>
        <button type="button" className="btn btn-ghost mt-5" onClick={() => setNetworkKey("elysium-mainnet")}>
          Switch to Elysium
        </button>
      </div>
    );
  }

  if (relayOn === null) return <div aria-busy="true" className="gl-card h-[480px] max-w-[640px] motion-safe:animate-pulse" />;

  if (!relayOn) {
    return (
      <div className="gl-card max-w-[640px] p-5 sm:p-7">
        <h2 className="t-title">Paused for now</h2>
        <p className="mt-2 text-[14px] leading-relaxed text-soft">
          Private launches and buys go out through the Gloam relay, which is off on Elysium right now. Your balance is untouched.
        </p>
      </div>
    );
  }

  const shared = {
    notes,
    feeBps,
    owner: address ?? null,
    connected: isConnected,
    addressProblem: (to: string) =>
      freshAddressProblem({ to, connected: address, deposited, targetProblem: (t) => cashOutTargetProblem(t, elysium) }),
  };

  return (
    <div className="max-w-[640px] space-y-4">
      <div role="tablist" aria-label="Montra" className="inline-flex gap-1 rounded-full bg-surface-2 p-1 dark:bg-panel dark:ring-1 dark:ring-line">
        {(["launch", "buy"] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={mode === m}
            onClick={() => setMode(m)}
            className={`gl-tap h-8 rounded-full px-3.5 text-[13px] transition-colors duration-200 ${
              mode === m ? "bg-panel font-medium text-foreground shadow-card dark:bg-surface-2" : "text-mute hover:text-foreground"
            }`}
          >
            {m === "launch" ? "Launch" : "Buy"}
          </button>
        ))}
      </div>
      {mode === "launch" ? <LaunchForm {...shared} /> : <BuyForm {...shared} />}
    </div>
  );
}

type Shared = {
  notes: readonly LocalNote[];
  feeBps: number | null;
  owner: Address | null;
  connected: boolean;
  addressProblem: (to: string) => string | null;
};

/** The largest single note in `asset`: one note pays for the whole launch or buy. */
function largestNote(notes: readonly LocalNote[], asset: Address): bigint {
  let most = 0n;
  for (const n of notes) {
    if (n.asset.toLowerCase() !== asset.toLowerCase()) continue;
    const a = BigInt(n.amountWei);
    if (a > most) most = a;
  }
  return most;
}

/** Why no single note covers `need` once the vault's fee is taken, or null when one does. */
function shortOf(need: bigint, largest: bigint, asset: Address, feeBps: number | null): string | null {
  if (need <= 0n || feeBps === null || largest >= noteForPrice(need, feeBps)) return null;
  return largest > 0n
    ? `One private balance pays for this, and your largest is ${formatAssetLabel(largest, asset)}. Add more privately first.`
    : `You have no private ${assetLabel(asset)} on Elysium yet. Add some privately first.`;
}

// --------------------------------------------------------------- fresh wallet

function FreshWallet({ id, value, onChange, problem, busy }: { id: string; value: string; onChange: (v: string) => void; problem: string | null; busy: boolean }) {
  const [key, setKey] = useState<Hex | null>(null);

  async function make() {
    // only here, only in this tab: viem's generator, then the key is shown once
    const { generatePrivateKey, privateKeyToAccount } = await import("viem/accounts");
    const k = generatePrivateKey();
    setKey(k);
    onChange(privateKeyToAccount(k).address);
  }

  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-[13px] text-mute">
          Fresh wallet
        </label>
        <button
          type="button"
          disabled={busy}
          onClick={() => void make()}
          className="inline-flex min-h-10 items-center text-[13px] text-mute underline underline-offset-4 hover:text-foreground disabled:opacity-50"
        >
          Make a new one
        </button>
      </div>
      <input
        id={id}
        className="gl-input mt-1 font-mono text-[14px]"
        placeholder="0x…"
        autoComplete="off"
        spellCheck={false}
        disabled={busy}
        readOnly={Boolean(key)}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={Boolean(problem)}
      />
      {problem ? (
        <p className="mt-1.5 text-[12.5px] leading-relaxed text-warn">{problem}</p>
      ) : (
        <p className="mt-1.5 text-[12.5px] leading-relaxed text-mute">The tokens go here. Use a wallet that has never touched your main one.</p>
      )}
      {key && (
        <div className="mt-3 rounded-[16px] bg-warn-soft px-4 py-3.5">
          <p className="text-[13px] font-medium text-foreground">Save this key now</p>
          <p className="mt-1 text-[12.5px] leading-relaxed text-soft">
            It controls the new wallet. Gloam never saves or sends it, can&apos;t show it again and can&apos;t recover it.
          </p>
          <div className="mt-2.5 flex items-start gap-2">
            <code className="min-w-0 flex-1 break-all rounded-[10px] bg-background px-3 py-2 font-mono text-[12.5px] leading-relaxed text-foreground">{key}</code>
            <CopyButton text={key} />
          </div>
          <button type="button" className="btn btn-ghost mt-3 w-full" onClick={() => setKey(null)}>
            I saved it. Hide the key
          </button>
        </div>
      )}
    </div>
  );
}

function useFreshWallet(addressProblem: (to: string) => string | null) {
  const [input, setInput] = useState("");
  const clean = input.trim();
  const problem = addressProblem(clean);
  const wallet: Address | null = clean && !problem && isAddress(clean) ? getAddress(clean) : null;
  return { input, setInput, problem, wallet };
}

function Working({ status }: { status: string }) {
  return (
    <div aria-live="polite" className="rounded-[16px] bg-sealed-soft px-4 py-3.5">
      <p className="text-[13.5px] text-foreground">{status}</p>
      <p className="mt-1 text-[12.5px] text-mute">Keep this tab open until it finishes.</p>
    </div>
  );
}

function Connect() {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] bg-surface px-4 py-3">
      <p className="text-[14px] text-mute">Connect the wallet that holds your private balance.</p>
      <WalletMenu />
    </div>
  );
}

function AmountField({
  id,
  label,
  value,
  onChange,
  asset,
  hint,
  bad,
  busy,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  asset: Address;
  hint: string;
  bad: string | null;
  busy: boolean;
}) {
  return (
    <div className="gl-inputcard px-4 py-3.5 sm:px-5" data-invalid={Boolean(bad)}>
      <label htmlFor={id} className="text-[13px] text-mute">
        {label}
      </label>
      <div className="mt-1 flex items-center gap-3">
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          disabled={busy}
          value={value}
          onChange={(e) => onChange(amountChars(e.target.value))}
          className="tnum w-full min-w-0 bg-transparent text-[34px] font-light leading-[1.15] tracking-[-0.02em] text-foreground outline-none! placeholder:text-faint"
        />
        <span className="shrink-0 text-[15px] text-mute">{assetLabel(asset)}</span>
      </div>
      <p className={`tnum mt-1 min-h-5 text-[12.5px] ${bad ? "text-warn" : "text-mute"}`}>{bad ?? hint}</p>
    </div>
  );
}

// --------------------------------------------------------------------- launch

type Menu = { rows: MontraRow[] } | { error: string } | null;

function useLaunchMenu(): Menu {
  const [menu, setMenu] = useState<Menu>(null);
  useEffect(() => {
    let live = true;
    void fetch("/api/montra", { cache: "no-store" })
      .then(async (r) => {
        const j = (await r.json().catch(() => null)) as { rows?: MontraRow[]; error?: string } | null;
        if (!live) return;
        if (r.ok && Array.isArray(j?.rows) && j.rows.length > 0) setMenu({ rows: j.rows });
        else setMenu({ error: j?.error ?? "Montra's launch menu can't be read right now. Try again shortly." });
      })
      .catch(() => live && setMenu({ error: "Montra's launch menu can't be read right now. Try again shortly." }));
    return () => {
      live = false;
    };
  }, []);
  return menu;
}

async function postMontra(kind: "image" | "metadata", body: BodyInit, type: string): Promise<string> {
  const res = await fetch(`/api/montra?kind=${kind}`, { method: "POST", headers: { "content-type": type }, body });
  const j = (await res.json().catch(() => null)) as { uri?: string; error?: string } | null;
  if (!res.ok || typeof j?.uri !== "string") throw new Error(j?.error ?? "Montra didn't take that upload. Try again.");
  return j.uri;
}

const httpsOrEmpty = (s: string) => (!s.trim() || /^https:\/\/\S+$/.test(s.trim()) ? null : "Links start with https://");

function LaunchForm({ notes, feeBps, owner, connected, addressProblem }: Shared) {
  const menu = useLaunchMenu();
  const rows = useMemo(() => (menu && "rows" in menu ? menu.rows : []), [menu]);
  const tiers = useMemo(() => [...new Set(rows.map((r) => r.totalFeePips))].sort((a, b) => a - b), [rows]);

  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [description, setDescription] = useState("");
  const [image, setImage] = useState<{ uri: string; preview: string } | null>(null);
  const [imageBusy, setImageBusy] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const [showLinks, setShowLinks] = useState(false);
  const [website, setWebsite] = useState("");
  const [twitter, setTwitter] = useState("");
  const [telegram, setTelegram] = useState("");
  const [tier, setTier] = useState<number | null>(null);
  const [antiSnipe, setWindow] = useState(0);
  const [firstBuy, setFirstBuy] = useState("");
  const [gas, setGas] = useState(GAS_DEFAULT);
  const [feesTo, setFeesTo] = useState<"wallet" | "holders">("wallet");
  const fresh = useFreshWallet(addressProblem);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ symbol: string; token: Address | null; hash: Hex } | null>(null);
  const working = useRef(false);

  const pickedTier = tier ?? (tiers.includes(10_000) ? 10_000 : (tiers[0] ?? null));
  const windows = useMemo(
    () => [...new Set(rows.filter((r) => r.totalFeePips === pickedTier).map((r) => r.earlyBuyFeeWindow))].sort((a, b) => a - b),
    [rows, pickedTier]
  );
  const pickedWindow = windows.includes(antiSnipe) ? antiSnipe : (windows[0] ?? 0);
  const row = pickedTier === null ? null : pickMontraRow(rows, pickedTier, pickedWindow);

  const firstBuyWei = firstBuy.trim() ? parseAssetAmount(firstBuy, MONTRA_NATIVE) : 0n;
  const gasWei = gas.trim() ? parseAssetAmount(gas, MONTRA_NATIVE) : 0n;
  const firstBuyBad = firstBuyWei === null ? "Enter an amount." : null;
  const gasBad = gasWei === null ? "Enter an amount." : gasWei > GAS_MAX ? "Up to 1 HYPE for gas." : null;
  const need = (firstBuyWei ?? 0n) + (gasWei ?? 0n);
  const most = largestNote(notes, MONTRA_NATIVE);
  const short = shortOf(need, most, MONTRA_NATIVE, feeBps);

  const nameClean = name.trim();
  const symbolClean = symbol.trim();
  const linkBad = httpsOrEmpty(website) ?? httpsOrEmpty(twitter) ?? httpsOrEmpty(telegram);
  const ready =
    connected &&
    owner !== null &&
    HASH_SCHEME === "poseidon" &&
    feeBps !== null &&
    nameClean.length > 0 &&
    nameClean.length <= 48 &&
    symbolClean.length > 0 &&
    symbolClean.length <= 12 &&
    description.length <= 500 &&
    !linkBad &&
    !imageBusy &&
    row !== null &&
    fresh.wallet !== null &&
    !firstBuyBad &&
    !gasBad &&
    need > 0n &&
    !short &&
    !busy;

  async function onImage(file: File | undefined) {
    setImageError(null);
    if (!file) return;
    if (!IMAGE_TYPES.includes(file.type)) return setImageError("Use a PNG, JPEG, WebP or GIF.");
    if (file.size > MAX_IMAGE_BYTES) return setImageError("Keep the image under 2 MB.");
    setImageBusy(true);
    try {
      const uri = await postMontra("image", file, file.type);
      setImage({ uri, preview: URL.createObjectURL(file) });
    } catch (e) {
      setImageError(errorText(e));
    } finally {
      setImageBusy(false);
    }
  }

  async function onLaunch() {
    if (working.current || !ready || !owner || !fresh.wallet || !row || feeBps === null) return;
    working.current = true;
    setBusy(true);
    setError(null);
    setStatus("Saving the token's details…");
    try {
      const socials = { website: website.trim(), twitter: twitter.trim(), telegram: telegram.trim() };
      const metadataURI = await postMontra(
        "metadata",
        JSON.stringify({ name: nameClean, symbol: symbolClean, description: description.trim(), image: image?.uri ?? "", ...socials }),
        "application/json"
      );
      const to = fresh.wallet;
      const out = await runPrivateLaunch({
        notes: notes.filter((n) => n.asset.toLowerCase() === MONTRA_NATIVE),
        feeBps,
        owner,
        onStatus: setStatus,
        to,
        gas: gasWei ?? 0n,
        launch: {
          name: nameClean,
          symbol: symbolClean,
          metadataURI,
          profile: { logo: image?.uri ?? "", description: description.trim(), socials: { ...socials, discord: "", extra: "" } },
          configId: BigInt(row.id),
          feeRecipients: [feesTo === "holders" ? MONTRA_HOLDERS : to],
          feeShares: [10_000],
          firstBuyAmount: firstBuyWei ?? 0n,
        },
      });
      if (out.refunded) throw new Error("The launch couldn't finish, so the money went back to your private balance, less 1% in fees.");
      setDone({ symbol: symbolClean, token: out.token, hash: out.hash });
    } catch (e) {
      setError(errorText(e));
    } finally {
      working.current = false;
      setBusy(false);
      setStatus(null);
    }
  }

  if (done) {
    const elysium = getNetwork("elysium-mainnet");
    return (
      <div className="gl-card p-5 sm:p-7">
        <h2 className="t-title">${done.symbol} is live</h2>
        <p className="mt-2 text-[14px] leading-relaxed text-soft">
          Launched from your private balance. Montra shows Gloam&apos;s launcher as the creator, and your fresh wallet holds the first buy.
        </p>
        <div className="mt-5 flex flex-wrap gap-3">
          {done.token && (
            <a href={montraTokenUrl(done.token)} target="_blank" rel="noreferrer" className="btn btn-ink">
              Open on Montra <ArrowUpRight />
            </a>
          )}
          <a href={elysium.explorerTx(done.hash)} target="_blank" rel="noreferrer" className="btn btn-ghost">
            Transaction <ArrowUpRight />
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="gl-card p-5 sm:p-7">
      <p className="max-w-[52ch] text-[14px] leading-relaxed text-mute">
        Launch on Montra from your private HYPE. The chain shows Gloam&apos;s launcher as the creator, not your wallet.
      </p>

      <div className="mt-6 space-y-5">
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_140px]">
          <div>
            <label htmlFor="montra-name" className="text-[13px] text-mute">
              Name
            </label>
            <input id="montra-name" className="gl-input mt-1 text-[14px]" maxLength={48} autoComplete="off" disabled={busy} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <label htmlFor="montra-symbol" className="text-[13px] text-mute">
              Ticker
            </label>
            <input
              id="montra-symbol"
              className="gl-input mt-1 text-[14px] uppercase"
              maxLength={12}
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              value={symbol}
              onChange={(e) => setSymbol(e.target.value.replace(/[^a-zA-Z0-9]/g, "").toUpperCase())}
            />
          </div>
        </div>

        <div>
          <p className="text-[13px] text-mute">Image</p>
          <div className="mt-1 flex items-center gap-4">
            <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-[16px] bg-surface-2">
              {/* eslint-disable-next-line @next/next/no-img-element -- a local preview of the picked file */}
              {image ? <img src={image.preview} alt="" className="h-full w-full object-cover" /> : null}
            </div>
            <label className={`btn btn-ghost ${busy || imageBusy ? "pointer-events-none opacity-50" : "cursor-pointer"}`}>
              {imageBusy ? "Uploading…" : image ? "Change" : "Pick an image"}
              <input type="file" accept={IMAGE_TYPES.join(",")} className="sr-only" disabled={busy || imageBusy} onChange={(e) => void onImage(e.target.files?.[0])} />
            </label>
          </div>
          {imageError && <p className="mt-1.5 text-[12.5px] leading-relaxed text-warn">{imageError}</p>}
        </div>

        <div>
          <label htmlFor="montra-about" className="text-[13px] text-mute">
            Description
          </label>
          <textarea
            id="montra-about"
            rows={3}
            maxLength={500}
            className="gl-input mt-1 resize-none text-[14px] leading-relaxed"
            disabled={busy}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
          {!showLinks ? (
            <button type="button" onClick={() => setShowLinks(true)} className="mt-1 inline-flex min-h-10 items-center text-[13px] text-mute underline underline-offset-4 hover:text-foreground">
              Add links
            </button>
          ) : (
            <div className="mt-3 space-y-2">
              {(
                [
                  ["Website", website, setWebsite],
                  ["X", twitter, setTwitter],
                  ["Telegram", telegram, setTelegram],
                ] as const
              ).map(([label, v, set]) => (
                <input
                  key={label}
                  aria-label={label}
                  placeholder={`${label} (https://…)`}
                  type="url"
                  autoComplete="off"
                  className="gl-input text-[14px]"
                  maxLength={200}
                  disabled={busy}
                  value={v}
                  onChange={(e) => set(e.target.value)}
                />
              ))}
              {linkBad && <p className="text-[12.5px] leading-relaxed text-warn">{linkBad}</p>}
            </div>
          )}
        </div>

        {menu && "error" in menu ? (
          <p className="text-[12.5px] leading-relaxed text-warn">{menu.error}</p>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <p className="text-[13px] text-mute">Trading fee</p>
              <Select
                variant="field"
                className="mt-1 w-full"
                label="Trading fee"
                disabled={busy || !menu}
                value={pickedTier ?? 0}
                onChange={(v) => setTier(v)}
                placeholder="Loading…"
                options={tiers.map((t) => ({ value: t, label: pct(t) }))}
              />
            </div>
            <div>
              <p className="text-[13px] text-mute">Early-buy fee</p>
              <Select
                variant="field"
                className="mt-1 w-full"
                label="Early-buy fee"
                disabled={busy || !menu}
                value={pickedWindow}
                onChange={(v) => setWindow(v)}
                placeholder="Loading…"
                options={windows.map((w) => ({ value: w, label: windowLabel(w), description: w ? "Stops snipers in the first moments" : undefined }))}
              />
            </div>
          </div>
        )}

        <AmountField
          id="montra-first-buy"
          label="First buy"
          value={firstBuy}
          onChange={setFirstBuy}
          asset={MONTRA_NATIVE}
          bad={firstBuyBad}
          busy={busy}
          hint={most > 0n ? `Largest private balance ${formatAssetLabel(most, MONTRA_NATIVE)}` : "Optional. Buys your own token at launch."}
        />

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="montra-gas" className="text-[13px] text-mute">
              HYPE for gas
            </label>
            <input
              id="montra-gas"
              inputMode="decimal"
              autoComplete="off"
              disabled={busy}
              value={gas}
              onChange={(e) => setGas(amountChars(e.target.value))}
              aria-invalid={Boolean(gasBad)}
              className="gl-input tnum mt-1 text-[14px]"
            />
            {gasBad && <p className="mt-1.5 text-[12.5px] leading-relaxed text-warn">{gasBad}</p>}
          </div>
          <div>
            <p className="text-[13px] text-mute">Creator fees</p>
            <Select
              variant="field"
              className="mt-1 w-full"
              label="Creator fees"
              disabled={busy}
              value={feesTo}
              onChange={(v) => setFeesTo(v)}
              options={[
                { value: "wallet", label: "Fresh wallet" },
                { value: "holders", label: "Token holders" },
              ]}
            />
          </div>
        </div>

        <FreshWallet id="montra-launch-wallet" value={fresh.input} onChange={fresh.setInput} problem={fresh.problem} busy={busy} />

        {short && <p className="text-[12.5px] leading-relaxed text-warn">{short}</p>}

        {busy && status ? (
          <Working status={status} />
        ) : connected ? (
          <button type="button" className="btn btn-ink btn-lg w-full" disabled={!ready} onClick={() => void onLaunch()}>
            {need > 0n && !firstBuyBad && !gasBad ? `Launch with ${formatAssetLabel(need, MONTRA_NATIVE)}` : "Launch privately"}
          </button>
        ) : (
          <Connect />
        )}

        {error && (
          <p role="alert" className="text-[13px] leading-relaxed text-warn">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------ buy

type Pool = (MontraPoolRead & { symbol: string; decimals: number }) | "none" | "unpaired" | "error" | null;

function BuyForm({ notes, feeBps, owner, connected, addressProblem }: Shared) {
  const [tokenInput, setTokenInput] = useState("");
  const [pool, setPool] = useState<Pool>(null);
  const [amount, setAmount] = useState("");
  const [gas, setGas] = useState(GAS_DEFAULT);
  const [slippage, setSlippage] = useState<number>(500);
  const [quote, setQuote] = useState<bigint | null>(null);
  const [quoteFailed, setQuoteFailed] = useState(false);
  const fresh = useFreshWallet(addressProblem);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ hash: Hex; symbol: string; token: Address } | null>(null);
  const working = useRef(false);
  const client = useMemo(() => publicClientFor(getNetwork("elysium-mainnet")), []);

  const tokenClean = tokenInput.trim();
  const token: Address | null = isAddress(tokenClean) ? getAddress(tokenClean) : null;

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- each token is read anew
    setPool(null);
    if (!token) return;
    let live = true;
    void (async () => {
      try {
        const { lens } = await montraContracts(client);
        const read = await readMontraPool(client, lens, token);
        if (!live) return;
        if (!read) return setPool("none");
        if (!isMontraVaultAsset(read.quote)) return setPool("unpaired");
        const [symbol, decimals] = await Promise.all([
          client.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }).catch(() => "tokens"),
          client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }).catch(() => 18),
        ]);
        if (live) setPool({ ...read, symbol, decimals: Number(decimals) });
      } catch {
        if (live) setPool("error");
      }
    })();
    return () => {
      live = false;
    };
  }, [token, client]);

  const p = pool && typeof pool === "object" ? pool : null;
  const asset = p?.quote ?? MONTRA_NATIVE;
  const native = asset.toLowerCase() === MONTRA_NATIVE;
  const spend = amount.trim() ? parseAssetAmount(amount, asset) : null;
  const keep = native ? (gas.trim() ? parseAssetAmount(gas, MONTRA_NATIVE) : 0n) : 0n;
  const amountBad = amount.trim() && spend === null ? "Enter an amount." : null;
  const gasBad = keep === null ? "Enter an amount." : keep > GAS_MAX ? "Up to 1 HYPE for gas." : null;
  const need = (spend ?? 0n) + (keep ?? 0n);
  const most = largestNote(notes, asset);
  const short = p ? shortOf(need, most, asset, feeBps) : null;

  // what the pool gives for `spend` now, read again as the amount settles
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a new amount needs a new quote
    setQuote(null);
    setQuoteFailed(false);
    if (!p || !spend || spend <= 0n) return;
    let live = true;
    const t = window.setTimeout(async () => {
      try {
        const { router } = await montraContracts(client);
        const { result } = await client.simulateContract({ address: router, abi: montraRouterAbi, functionName: "quoteExactIn", args: [p.key, p.zeroForOne, spend] });
        if (live) setQuote(result);
      } catch {
        if (live) setQuoteFailed(true);
      }
    }, 400);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [p, spend, client]);

  const minOut = quote !== null ? (quote * BigInt(10_000 - slippage)) / 10_000n : null;
  const ready =
    connected &&
    owner !== null &&
    HASH_SCHEME === "poseidon" &&
    feeBps !== null &&
    p !== null &&
    spend !== null &&
    spend > 0n &&
    !gasBad &&
    minOut !== null &&
    minOut > 0n &&
    fresh.wallet !== null &&
    !short &&
    !busy;

  async function onBuy() {
    if (working.current || !ready || !p || !owner || !fresh.wallet || minOut === null || spend === null || feeBps === null) return;
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      const out = await runPrivateBuy({
        notes: notes.filter((n) => n.asset.toLowerCase() === asset.toLowerCase()),
        feeBps,
        owner,
        onStatus: setStatus,
        asset,
        spend,
        buy: { key: p.key, zeroForOne: p.zeroForOne, minAmountOut: minOut, to: fresh.wallet, keep: keep ?? 0n },
      });
      if (out.refunded) throw new Error("The buy couldn't finish, so the money went back to your private balance, less 1% in fees.");
      setDone({ hash: out.hash, symbol: p.symbol, token: p.token });
    } catch (e) {
      setError(errorText(e));
    } finally {
      working.current = false;
      setBusy(false);
      setStatus(null);
    }
  }

  if (done) {
    const elysium = getNetwork("elysium-mainnet");
    return (
      <div className="gl-card p-5 sm:p-7">
        <h2 className="t-title">Bought ${done.symbol}</h2>
        <p className="mt-2 text-[14px] leading-relaxed text-soft">Paid from your private balance. The tokens are in your fresh wallet.</p>
        <div className="mt-5 flex flex-wrap gap-3">
          <a href={montraTokenUrl(done.token)} target="_blank" rel="noreferrer" className="btn btn-ink">
            Open on Montra <ArrowUpRight />
          </a>
          <a href={elysium.explorerTx(done.hash)} target="_blank" rel="noreferrer" className="btn btn-ghost">
            Transaction <ArrowUpRight />
          </a>
        </div>
      </div>
    );
  }

  const poolLine =
    pool === "none"
      ? "That isn't a Montra token."
      : pool === "unpaired"
        ? "This token trades against an asset the Elysium vault doesn't hold."
        : pool === "error"
          ? "Couldn't read Montra right now. Try again shortly."
          : null;

  return (
    <div className="gl-card p-5 sm:p-7">
      <p className="max-w-[52ch] text-[14px] leading-relaxed text-mute">
        Buy any Montra token from your private balance. The chain shows Gloam&apos;s launcher as the buyer, not your wallet.
      </p>

      <div className="mt-6 space-y-5">
        <div>
          <label htmlFor="montra-token" className="text-[13px] text-mute">
            Token
          </label>
          <input
            id="montra-token"
            className="gl-input mt-1 font-mono text-[14px]"
            placeholder="0x…"
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            aria-invalid={Boolean(poolLine) || (tokenClean !== "" && !token)}
          />
          {tokenClean && !token ? (
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-warn">Paste the token&apos;s 0x address.</p>
          ) : poolLine ? (
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-warn">{poolLine}</p>
          ) : p ? (
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-mute">
              ${p.symbol}, paid in {assetLabel(asset)}, {pct(p.totalFeePips)} fee
            </p>
          ) : token ? (
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-mute">Reading Montra…</p>
          ) : null}
        </div>

        {p && (
          <>
            <AmountField
              id="montra-spend"
              label="You pay"
              value={amount}
              onChange={setAmount}
              asset={asset}
              bad={amountBad}
              busy={busy}
              hint={
                quote !== null
                  ? `About ${Number(formatUnits(quote, p.decimals)).toLocaleString(undefined, { maximumFractionDigits: 2 })} $${p.symbol}`
                  : quoteFailed
                    ? "Couldn't price this right now."
                    : most > 0n
                      ? `Largest private balance ${formatAssetLabel(most, asset)}`
                      : " "
              }
            />

            {p.buyFeePips > p.totalFeePips && (
              <p className="text-[12.5px] leading-relaxed text-warn">An early-buy fee of {pct(p.buyFeePips)} applies right now. It drops over the first minutes.</p>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              {native ? (
                <div>
                  <label htmlFor="montra-buy-gas" className="text-[13px] text-mute">
                    HYPE for gas
                  </label>
                  <input
                    id="montra-buy-gas"
                    inputMode="decimal"
                    autoComplete="off"
                    disabled={busy}
                    value={gas}
                    onChange={(e) => setGas(amountChars(e.target.value))}
                    aria-invalid={Boolean(gasBad)}
                    className="gl-input tnum mt-1 text-[14px]"
                  />
                  {gasBad && <p className="mt-1.5 text-[12.5px] leading-relaxed text-warn">{gasBad}</p>}
                </div>
              ) : (
                <p className="self-end text-[12.5px] leading-relaxed text-mute">The fresh wallet needs its own HYPE for gas to move the tokens later.</p>
              )}
              <div>
                <p className="text-[13px] text-mute">Price can move</p>
                <Select
                  variant="field"
                  className="mt-1 w-full"
                  label="Price can move"
                  disabled={busy}
                  value={slippage}
                  onChange={(v) => setSlippage(v)}
                  options={SLIPPAGES.map((s) => ({ value: s, label: `Up to ${pct(s * 100)}` }))}
                />
              </div>
            </div>

            <FreshWallet id="montra-buy-wallet" value={fresh.input} onChange={fresh.setInput} problem={fresh.problem} busy={busy} />

            {short && <p className="text-[12.5px] leading-relaxed text-warn">{short}</p>}
          </>
        )}

        {busy && status ? (
          <Working status={status} />
        ) : connected ? (
          <button type="button" className="btn btn-ink btn-lg w-full" disabled={!ready} onClick={() => void onBuy()}>
            {p && spend && spend > 0n ? `Buy with ${formatAssetLabel(spend, asset)}` : "Buy privately"}
          </button>
        ) : (
          <Connect />
        )}

        {error && (
          <p role="alert" className="text-[13px] leading-relaxed text-warn">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
