import type { Metadata } from "next";
import { ELYSIUM, ELYSIUM_LIVE_SINCE } from "@/lib/elysium";
import { BNB, BNB_LIVE_SINCE } from "@/lib/bnb";
import { ARC, ARC_LIVE_SINCE } from "@/lib/arc";
import Link from "next/link";
import { LegalLayout } from "@/components/LegalLayout";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { FINAL_KEY_TESTNET_NAMES, MAINNET_PROOFS_SENTENCE, OLD_VAULTS_SENTENCE, PQ_MAINNET, PQ_TESTNET_NAMES, agree } from "@/lib/proofSystemCopy";

export const metadata: Metadata = { title: "Disclosures" };

export default function DisclosuresPage() {
  return (
    <LegalLayout title="Disclosures" updated="December 10, 2026">
      <p>
        Please read these disclosures carefully before using Gloam or any related
        interface.
      </p>
      <h2>Risk of loss</h2>
      <p>
        Digital assets, including cryptocurrencies and tokenized real-world
        assets such as stock tokens, can lose value rapidly and in full. Past
        performance is not indicative of future results. You may lose some or
        all of the assets you use with the protocol or related smart contracts.
      </p>
      <h2>Smart contract & protocol risk</h2>
      <p>
        Smart contracts may contain bugs, economic design flaws, or be exploited.
        Upgrades, admin keys, oracles, bridges, and sequencers introduce
        additional risk. Audits do not eliminate risk.
      </p>
      <h2>Mainnet</h2>
      <p>
        Since Gloam&apos;s mainnet launch on 21 October 2026, the mainnet pools
        on Robinhood Chain and Tempo have been live, and since 26 October 2026
        the pools on Base and Ethereum
        {ELYSIUM ? `, and since ${ELYSIUM_LIVE_SINCE} the pool on Elysium, a new chain with one sequencer at launch` : ""}
        {BNB ? `, and since ${BNB_LIVE_SINCE} the pool on BNB Chain` : ""}
        {ARC ? `, and since ${ARC_LIVE_SINCE} the pool on Arc` : ""}.
        The contracts were reviewed internally before launch. Kann Audits then
        reviewed the vault contracts (<Link href="/security">report, 1 November
        2026</Link>) and found no Critical, High or Medium issues.
        {PQ_MAINNET
          ? " The post-quantum vaults run the same vault code, so none of its findings is fixed in them; the security page gives each finding's status."
          : " Its findings are acknowledged and not fixed; changes land in the next vault."}{" "}
        The swap routers, circuits, app and relay were not part of that review
        {PQ_MAINNET ? ", nor were the post-quantum verifiers, the move routers and GloamProofStage, which have not had an outside review yet" : ""}.
      </p>
      <p>
        Deposits have limits, set for each asset. On Robinhood Chain, Tempo,
        Base and Ethereum the stablecoins, $GLOAM and ETH have no deposit limit
        today, except ETH on Robinhood Chain, capped at 11 per deposit and 110
        in total; AI there is capped at 400,000 per deposit and 4,000,000 in
        total, and ORBIO at 1,000,000 and 10,000,000.
        {ELYSIUM ? " On Elysium, USDC is capped at 500 per deposit and 25,000 in total, HYPE at 12 and 600, KNTQ at 1,400 and 70,000, and CLOAK at 10,000,000 and 100,000,000." : ""}
        {BNB ? " On BNB Chain, USDT, USDC and BNB have no deposit limit, and BDX is capped at 100,000 per deposit and 2,000,000 in total." : ""}
        {ARC ? " On Arc the vault takes USDC only; the app shows its limit before you sign." : ""} Cash outs and
        private payments are never limited.
        Direct deposits and private payments are free; a cash out costs {CASH_OUT_FEE_PERCENT} of
        its amount. Money bridged in from another chain pays the bridge&apos;s
        fees, shown before you send.
      </p>
      <p>
        Each mainnet vault{PQ_MAINNET ? ", the original and the post-quantum vault alike," : ""} is
        owned by a guard contract run by a 2 of 3 multisig
        {ELYSIUM ? " (on Elysium, by a single wallet)" : ""}, cash-out fees go
        to a separate treasury wallet since 24 October 2026, and the Gloam team
        runs the relay. The relay only submits
        transactions that are already proven and pays their network fee; it
        cannot move or redirect money. No function lets the team take pooled
        funds. Raising limits or adding assets waits a public three-day
        timelock, and the guard cannot change a vault&apos;s verifiers or hand
        the vault on; the owner can lower limits or close deposits at once.
        {ELYSIUM &&
          " Elysium's vault is owned by a guard contract from its deploy: its verifiers can never be changed, and its limits and fee change only through the same three-day timelock."}
        {BNB &&
          " BNB Chain's vault is owned the same way from its deploy, and a 2 of 3 multisig runs its guard."}
        {ARC &&
          " Arc's vault is owned the same way from its deploy, by a guard with no sweep, and a 2 of 3 multisig runs it."}
      </p>
      {PQ_MAINNET ? (
        <p>
          The Robinhood Chain and Tempo testnets use test tokens and
          single-party development keys.
          {PQ_TESTNET_NAMES ? ` ${PQ_TESTNET_NAMES} ${agree(PQ_TESTNET_NAMES, "uses", "use")} test tokens and post-quantum proofs.` : ""}
          {FINAL_KEY_TESTNET_NAMES ? ` ${FINAL_KEY_TESTNET_NAMES} ${agree(FINAL_KEY_TESTNET_NAMES, "uses", "use")} test tokens and the final keys.` : ""}{" "}
          {MAINNET_PROOFS_SENTENCE} {OLD_VAULTS_SENTENCE}
        </p>
      ) : (
        <p>
          The Robinhood Chain and Tempo testnets use test tokens and
          single-party development keys. Base Sepolia and Ethereum Sepolia use
          test tokens and the final keys.
          Mainnet uses the final keys from the 13-contributor trusted setup.
        </p>
      )}
      <h2>Privacy is not absolute</h2>
      <p>
        Shielded balances and private transactions reduce public visibility;
        they do not make activity invisible to all parties in all conditions.
        Timing analysis, amount correlation at the edge of a privacy set, user
        error, malware, and legal process may still expose information.
      </p>
      <h2>Regulatory uncertainty</h2>
      <p>
        Tokenized equities and privacy technologies sit in evolving regulatory
        environments. Availability of assets and features may depend on
        jurisdiction. You are responsible for determining whether use is lawful
        for you.
      </p>
      <h2>No custody</h2>
      <p>
        Gloam interfaces do not custody user funds. You interact with networks
        and contracts through your own wallet. Support cannot recover lost keys
        or reverse confirmed transactions.
      </p>
      <h2>Third-party & chain risk</h2>
      <p>
        Robinhood Chain, Tempo, Ethereum, bridges, RPCs, and other infrastructure may
        halt, reorg, censor, or fail. We do not control those systems.
      </p>
      <h2>Interface only</h2>
      <p>
        Website and app UIs may be one of several ways to interact with
        underlying contracts. The interface can go offline while contracts
        remain reachable by other means.
      </p>
      <h2>Forward-looking statements</h2>
      <p>
        Roadmaps, “coming soon” features, and testnet plans are aspirational.
        Nothing obligates us to ship any feature on any timeline.
      </p>
      <h2>Related documents</h2>
      <p>
        <a href="/terms">
          Terms of Use
        </a>
        {" · "}
        <a href="/privacy">
          Privacy Policy
        </a>
        {" · "}
        <a href="/cookies">
          Cookie Policy
        </a>
      </p>
    </LegalLayout>
  );
}
