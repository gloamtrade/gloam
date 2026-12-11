import type { Metadata } from "next";
import Link from "next/link";
import { DocsLayout } from "@/components/DocsLayout";
import { FlowDiagram } from "@/components/docs/FlowDiagram";
import { joinNames, mainnetPool } from "@/lib/mainnet";
import { ELYSIUM, ELYSIUM_LIVE_SINCE } from "@/lib/elysium";
import { BNB, BNB_LIVE_SINCE } from "@/lib/bnb";
import { ARC, ARC_LIVE_SINCE } from "@/lib/arc";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { liveSwapMainnets, pqSwapsLiveAnywhere, swapPqLive, swapsPausedForMove } from "@/lib/vaultSwap";
import { FINAL_KEY_TESTNET_NAMES, MAINNET_PROOFS_SENTENCE, PQ_BORN_NAMES, PQ_EVERY_MOVED, PQ_MAINNET, PQ_MOVED_NAMES, PQ_TESTNET_NAMES, agree } from "@/lib/proofSystemCopy";

/** Base and Ethereum mainnet move from "still ahead" to live once their pools are in (lib/mainnet.ts). */
const BASE_LIVE = mainnetPool(8453) !== null;
const ETHEREUM_LIVE = mainnetPool(1) !== null;
const LATER = joinNames(
  [BASE_LIVE ? "Base (8453)" : null, ETHEREUM_LIVE ? "Ethereum (1)" : null, ELYSIUM ? `Elysium (${ELYSIUM.chainId})` : null, BNB ? `BNB Chain (${BNB.chainId})` : null, ARC ? `Arc (${ARC.chainId})` : null].filter(
    (n): n is string => n !== null,
  ),
);

export const metadata: Metadata = {
  title: "Production gate",
  description:
    "What was in place before Gloam launched on mainnet, what came after, and what is still ahead: final ceremony keys, deposit limits, timelock, internal review, the Kann Audits vault review, owner guards, post-quantum vaults.",
};

export default function DocsProductionPage() {
  return (
    <DocsLayout
      title="Production gate"
      lede="What mainnet cleared before launch, and what is still ahead."
      glance={[
        { label: "Mainnet", value: "Live since 21 Oct, 13:00 UTC" },
        PQ_MAINNET ? { label: "Proofs", value: "Post-quantum, no setup" } : { label: "Keys", value: "Final, 13 contributors" },
        { label: "Review", value: PQ_MAINNET ? "Internal; Kann on the original vault" : "Internal; Kann on the vault" },
        { label: "Testnet", value: "Test funds" },
      ]}
    >
      <h2>Why this page exists</h2>
      <p>
        Mainnet is live, and we keep a plain list of
        what had to be true before it opened, what is in place now, and what is
        not done yet. The app proves shield, unshield, and private send in the
        browser, and that is real cryptography.{" "}
        {PQ_MAINNET ? (
          <>
            {MAINNET_PROOFS_SENTENCE} The old vaults, which keep the notes made
            before the move until their owner moves them, use the final keys
            from the production trusted setup (see the{" "}
            <a href="https://github.com/gloamtrade/gloam/releases/tag/ceremony-final">transcript</a>).
          </>
        ) : (
          <>
            On mainnet the proofs use the
            final keys from the production trusted setup (see the{" "}
            <a href="https://github.com/gloamtrade/gloam/releases/tag/ceremony-final">transcript</a>).
          </>
        )}{" "}
        The Robinhood Chain and Tempo testnets keep development keys, which
        are <strong>not</strong> safe for mainnet, so they stay testnet only.
        {PQ_MAINNET ? (
          <>
            {PQ_TESTNET_NAMES ? ` ${PQ_TESTNET_NAMES} ${agree(PQ_TESTNET_NAMES, "checks", "check")} post-quantum proofs like mainnet.` : ""}
            {FINAL_KEY_TESTNET_NAMES ? ` ${FINAL_KEY_TESTNET_NAMES} ${agree(FINAL_KEY_TESTNET_NAMES, "runs", "run")} the final keys.` : ""}
          </>
        ) : (
          " Base Sepolia and Ethereum Sepolia run the final keys."
        )}
      </p>

      <FlowDiagram
        title="Gate order"
        steps={[
          {
            n: "1",
            title: "Production ceremony (done)",
            body: "Done 17 October: the public Hermez Powers of Tau, then 13 contributions to the six mainnet circuits, sealed with drand round 6561386. Transcript public. The mainnet verifiers and the app's mainnet proofs use these keys.",
          },
          {
            n: "2",
            title: "Internal review (done)",
            body: "Contracts and circuits reviewed internally before launch. The review finished on 20 October with no Critical or High findings open.",
          },
          {
            n: "3",
            title: "Limits and timelock (in place)",
            body: "Deposit limits cap what the pools take. Raising a limit or adding an asset waits a public 3-day timelock, and the owner can lower limits or close deposits at once. Since an owner guard holds each vault, no verifier can be changed at all.",
          },
          {
            n: "4",
            title: "Mainnet deploy (done)",
            body: `New ShieldPoolPayments pools on Robinhood Chain and Tempo mainnet (21 October 2026), then Base and Ethereum mainnet (26 October 2026)${ELYSIUM ? `, then Elysium mainnet (${ELYSIUM_LIVE_SINCE}), owned by a VaultOwnerGuard from its deploy` : ""}${BNB ? `, then BNB Chain mainnet (${BNB_LIVE_SINCE}), owned the same way and run by a 2 of 3 Safe` : ""}: payments only, no sealed swap. ${PQ_MAINNET ? "Until the move to post-quantum vaults, the app proved with the final keys there." : "The app proves with the final keys there."}${ARC ? ` Arc mainnet (${ARC_LIVE_SINCE}) launched on a post-quantum vault from the start, with no old vault and no move router, owned by VaultOwnerGuardArc, a guard with no sweep, run by the same Safe.` : ""}`,
          },
          {
            n: "5",
            title: "Private swap routers (deployed)",
            body: `One router each on Robinhood Chain and Tempo mainnet, with no upgrade. Tempo's has no owner; Robinhood Chain's owner can add a pool with 3 days of public notice and take one off at once, and nothing else. They use only the vault's normal release and deposit calls, so the vault did not change. Reviewed internally before deploy, not externally audited.${swapsPausedForMove() ? " Both are bound to the original vaults, so private swaps are paused while balances move to the post-quantum vaults; new routers bound to the post-quantum vaults are deployed and not open for new swaps yet." : ""}${pqSwapsLiveAnywhere() ? ` New swaps now go through new routers bound to the post-quantum vaults on ${liveSwapMainnets()}, the same contracts with the new vault in place of the old one, owned by the Gloam Owner Safe on ${joinNames(["Robinhood Chain", "Base", "Ethereum", ...(BNB && swapPqLive(56) ? ["BNB Chain"] : [])])}, by the owner wallet on Elysium, and by nobody on Tempo.${BNB && swapPqLive(56) ? " BNB Chain's was deployed on 11 December 2026 from the same source; BNB Chain had no swap router before." : ""} They were reviewed internally twice on 10 December 2026, not externally. The earlier routers stay for refunds of swaps made through them.` : ""}`,
          },
          {
            n: "6",
            title: "Kann Audits vault review (done)",
            body: PQ_MAINNET
              ? "After launch, Kann Audits reviewed the vault contracts, now the original vaults (report, 1 November 2026), and found no Critical, High or Medium issues. The post-quantum vaults run the same vault code, so none of its findings is fixed in them; some no longer apply because an owner guard holds each vault. Each finding's status is on the security page."
              : "After launch, Kann Audits reviewed the vault contracts (report, 1 November 2026) and found no Critical, High or Medium issues. Its findings are acknowledged and not fixed: the vault cannot be upgraded, so changes land in the next vault.",
          },
          ...(PQ_MAINNET
            ? [
                {
                  n: "7",
                  title: "Post-quantum vaults (done)",
                  body: `On 6 December 2026 the Ethereum Foundation said BN254, the curve under Groth16, should be treated as insecure. By 9 December ${PQ_EVERY_MOVED ? (PQ_BORN_NAMES ? "every EVM mainnet live then" : "every EVM mainnet") : PQ_MOVED_NAMES} had a new vault: the same vault contract code with hash-based verifiers (no trusted setup, no proving keys), and a move router next to it. New deposits go to the new vaults; a note made before moves across in one transaction, which only its owner can start.${PQ_BORN_NAMES ? ` ${PQ_BORN_NAMES} launched later on the same post-quantum vault directly, with no old vault and no move router.` : ""} GloamProofStage sends a cash out or private send that is too large for one transaction in parts. The post-quantum verifiers, the move routers and GloamProofStage were not part of the Kann Audits review, and no outside firm has reviewed them yet; they were tested internally, including fork tests against the live vaults with real proofs.`,
                },
              ]
            : []),
        ]}
      />

      <p>
        The report, what it covered and how to report a bug are on the{" "}
        <Link href="/security">security page</Link>.
      </p>

      <h2>Ceremony checklist (keys)</h2>
      <ul>
        <li>Done: phase 1 is the public Hermez Powers of Tau (54 contributors)</li>
        <li>
          Done: phase 2, 13 contributions to shield, unshield, transfer,
          solvency, receipt and payroll_total, each round a public release
        </li>
        <li>
          Done: the final keys and their Solidity verifiers, exported byte for byte
          (<code>contracts/src/verifiers/final</code>), same public inputs layout v2
        </li>
        <li>
          Done: their SHA-256 fingerprints are pinned, and each network proves with its own
          set: dev keys on the Robinhood Chain and Tempo testnets, the final
          keys on mainnet, Base Sepolia and Ethereum Sepolia
          {PQ_MAINNET &&
            ". Since the move, the final keys serve the old vaults, Ethereum Sepolia and shareable proofs; the new vaults need no keys"}
        </li>
        <li>
          Done: the mainnet deploy refuses to create a pool unless its verifiers accept
          proofs made with the final keys and reject proofs made with the dev keys
        </li>
        <li>Destroy or never re-use toxic waste from the ceremony</li>
      </ul>

      <h2>Mainnet at launch</h2>
      <ul>
        <li>
          <strong>Pools.</strong> <code>ShieldPoolPayments</code> on Robinhood
          Chain (4663) and Tempo (4217).
          {LATER ? ` ${LATER} joined later on the same deploy and keys.` : ""}{" "}
          Addresses and assets are on{" "}
          <Link href="/docs/chain#mainnet">Networks</Link>.
        </li>
        <li>
          <strong>Deposit limits.</strong> Every asset opened with a limit per
          deposit and in total, and they have been raised through the timelock
          since. Today most stablecoins have none. Cash outs and private
          payments are never limited. Each vault&apos;s live limits are on{" "}
          <Link href="/compliance#assets">Compliance</Link>, read from the vault.
        </li>
        <li>
          <strong>No admin withdraw.</strong> No function lets the team take
          pooled funds. Notes leave only through an unshield proof.
        </li>
        <li>
          <strong>Fees.</strong> Direct deposits and private payments are free. A
          cash out costs {CASH_OUT_FEE_PERCENT}. Money bridged in from another chain pays the
          bridge&apos;s fees. Gloam currently puts half of its protocol fees toward $GLOAM
          buybacks, a treasury decision that can change; half of what is bought is
          burned and half goes to the treasury.
        </li>
      </ul>

      <h2>What was hardened before mainnet</h2>
      <ul>
        <li>Real on-chain verifiers (no always-true mock on the funded pool)</li>
        <li>Browser prove path with artifact hash checks</li>
        <li>Private send does not keep the payment note on the sender</li>
        <li>Hardened pool: a bound shield proof and 128-bit amount range checks (audit C1/C2)</li>
        <li>Two-step ownership and a one-way shield-verifier set (audit M-4)</li>
        <li>
          Note secrets and receive keys encrypted at rest (AES-GCM under an
          IndexedDB device key, or that key wrapped by a passkey, audit M-1)
        </li>
        <li>
          Claimed payments secured on claim: moved into a fresh note only the
          payee knows, so the payer cannot spend them back
        </li>
      </ul>

      <h2>What is still ahead</h2>
      <ul>
        <li>
          <strong>External review beyond the vault.</strong> The{" "}
          <Link href="/security">Kann Audits report</Link> covers the vault
          contracts only. The swap routers, circuits, app and relay were not
          part of it{PQ_MAINNET ? ", nor were the post-quantum verifiers, the move routers and GloamProofStage" : ""}. Deposit limits cap how much the pools can hold.
        </li>
        <li>
          <strong>Owner guard.</strong> A VaultOwnerGuard holds each mainnet
          vault{PQ_MAINNET ? ", original and post-quantum alike" : ""}. It
          forwards deposit limit and fee changes and the sweep of coin sent by
          mistake, and nothing else, so a vault&apos;s proof checkers and
          ownership can never change. The Gloam Owner Safe, 2 of 3, runs the
          guards{ELYSIUM ? " (on Elysium, the owner wallet until Safe runs there)" : ""}.
          The guard has had internal review only. Cash-out fees go to the
          treasury (<code>0xB3900ac9350903218e4c7597bAb0f008F01B30B8</code>).
          Read <code>owner()</code> on a vault, or check{" "}
          <Link href="/verify#contracts">Verify</Link>. What that costs is in the{" "}
          <Link href="/docs/threat-model">threat model</Link>.
        </li>
        <li>
          <strong>Relayer.</strong> The Gloam team runs it at launch. It only
          submits already-proven transactions and pays gas; it cannot move or
          redirect money. If it is down, you can send from your own wallet.
        </li>
        <li>
          <strong>Anonymity set.</strong> The mainnet pools are new, so the
          crowd of notes to hide among is thin at first. It grows with use.
        </li>
        <li>
          <strong>Swap amounts.</strong> A{" "}
          <Link href="/docs/private-swaps">private swap</Link> hides who
          swapped, not the tokens or the amounts. The old sealed trade, which
          tried to hide the size too, is retired and stays off
        </li>
        {!BASE_LIVE && (
          <li>
            <strong>Base mainnet.</strong> Next on the same deploy script and
            final keys. Base Sepolia, its testnet, has run it since 24
            October; Base mainnet follows once that is tested end to end. See{" "}
            <Link href="/docs/chain#base">Networks</Link>.
          </li>
        )}
        {!ETHEREUM_LIVE && (
          <li>
            <strong>Ethereum mainnet.</strong> Next on the same deploy script
            and final keys. Ethereum Sepolia, its testnet, has run it since 25
            October. The relay pays Ethereum gas only under its ceiling, 3 gwei
            by default, and waits above it. See{" "}
            <Link href="/docs/chain#ethereum">Networks</Link>.
          </li>
        )}
        <li>
          <strong>Stronger key custody.</strong> Notes and receive keys are encrypted at rest, but
          the key is device-bound; a wallet-bound or passphrase key is still open
        </li>
      </ul>

      <p>
        Security policy: <Link href="/disclosures">Disclosures</Link> · repo{" "}
        <code>SECURITY.md</code>. Product status:{" "}
        <Link href="/docs/product">What ships when</Link>.
      </p>
    </DocsLayout>
  );
}
