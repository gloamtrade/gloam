import type { Metadata } from "next";
import Link from "next/link";
import { DocsLayout } from "@/components/DocsLayout";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { swapsPausedForMove } from "@/lib/vaultSwap";

export const metadata: Metadata = {
  title: "Quickstart",
  description:
    "Shield your first private balance on Robinhood Chain or Tempo in about ten minutes with @gloamtrade/sdk: install, prove, deposit, cash out. On mainnet, or on testnet.",
};

export default function DocsQuickstartPage() {
  return (
    <DocsLayout
      title="Quickstart"
      lede="Go from an empty project to a real private balance in about ten minutes, on mainnet or on testnet. Every step below runs: no mocks, real zero-knowledge proofs, checked on chain."
      glance={[
        { label: "Time", value: "~10 minutes" },
        { label: "Runtime", value: "browser or node" },
        { label: "Chain", value: "Robinhood Chain 4663, or testnet 46630" },
        { label: "You end with", value: "a spendable private note" },
      ]}
      quickLinks={[
        { href: "/docs/sdk/reference", label: "API reference" },
        { href: "/docs/sdk", label: "SDK overview" },
        { href: "/docs/chain", label: "Networks" },
        { href: "/docs/testnet", label: "Practice on testnet" },
        { href: "/docs/agents", label: "Build a private agent" },
      ]}
    >
      <h2>Fastest start</h2>
      <p>Scaffold a working private app in one command:</p>
      <pre>
        <code>{`npm create gloam-app@latest my-private-app
cd my-private-app && npm install && npm run dev`}</code>
      </pre>
      <p>
        That gives you the browser shield flow, wired and running on{" "}
        <code>localhost:3000</code>. The rest of this page builds the same thing
        by hand so you understand each piece.
      </p>

      <h2>What you need</h2>
      <ul>
        <li>
          Node 18+ (or a browser app with a bundler, such as Next or Vite). The SDK ships
          TypeScript source, transpiled by your bundler. Use <code>@gloamtrade/sdk</code>{" "}
          0.13.1 or later: it knows the post-quantum vault on every EVM mainnet.
        </li>
        <li>
          <strong>For mainnet:</strong> USDG on Robinhood Chain
          (chain id <code>4663</code>) plus a little ETH for gas, or USDC.e,
          pathUSD, USDT0 or OUSD on Tempo (<code>4217</code>), where gas is paid
          in stablecoins. Each vault sets its own deposit limits per asset; those
          stablecoins have none today. See{" "}
          <Link href="/docs/chain#mainnet">Networks</Link>.
        </li>
        <li>
          <strong>To practice first:</strong> a wallet on Robinhood Chain
          testnet (<code>46630</code>) with test ETH. See{" "}
          <Link href="/docs/testnet">practice on testnet</Link>.
        </li>
        <li>
          The prover files for your chain (step 2).
        </li>
      </ul>

      <h2>1. Install</h2>
      <p>
        <code>viem</code> handles signing and RPC. The post-quantum prover is in
        the SDK (<code>pqWasmBackend</code>) and loads its WebAssembly at run time.{" "}
        <code>snarkjs</code> is the Groth16 peer, for the testnets that still use
        Groth16 and for notes made before the move; it loads only when you make
        one of those proofs.
      </p>
      <pre>
        <code>{`npm install @gloamtrade/sdk viem
npm install snarkjs   # peer, for Groth16 proofs (testnets, old vaults)`}</code>
      </pre>

      <h2>2. Get the prover</h2>
      <p>
        Every deposit and spend needs a proof, and the vault decides which
        kind. Since 9 December 2026 every EVM mainnet has a new vault that checks
        post-quantum proofs: hash-based, with no trusted setup and no proving
        keys. <code>pqNetwork(net)</code> points a network at its new vault and
        sets <code>proofSystem</code> to <code>&quot;pq&quot;</code>. Base Sepolia
        (<code>84532</code>) moved too.
      </p>
      <p>
        A post-quantum proof needs three files, all served from{" "}
        <code>https://www.gloam.trade/circuits</code> and pinned by SHA-256 in
        the SDK: the prover&apos;s WebAssembly (<code>PQ_ARTIFACTS.prover</code>),
        the circuit&apos;s <code>.pqc</code> blob (<code>PQ_ARTIFACTS.blob</code>)
        and the circuit&apos;s witness generator (<code>CIRCUIT_SHA256.wasm</code>).
        Check each one before you use it. A deposit proof is about 61 KB, a
        payment or cash-out proof about 152 KB.
      </p>
      <pre>
        <code>{`import {
  GLOAM_ARTIFACTS_URL, PQ_ARTIFACTS, CIRCUIT_SHA256,
  pqProver, pqWasmBackend, type PqCircuit,
} from "@gloamtrade/sdk";

// fetch a file and refuse it unless its SHA-256 is the pinned one
async function pinned(file: string, sha256: string): Promise<Uint8Array> {
  const bytes = new Uint8Array(await (await fetch(\`\${GLOAM_ARTIFACTS_URL}/\${file}\`)).arrayBuffer());
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
  if (hex !== sha256) throw new Error(\`\${file} does not match its pin\`);
  return bytes;
}

// the hash-based prover; keep it for every proof
const backend = await pqWasmBackend(await pinned(PQ_ARTIFACTS.prover.file, PQ_ARTIFACTS.prover.sha256));

// a prover for one circuit on a post-quantum vault
const pqProve = (circuit: PqCircuit) =>
  pqProver({
    backend,
    circuit,
    load: async () => ({
      blob: await pinned(PQ_ARTIFACTS.blob[circuit].file, PQ_ARTIFACTS.blob[circuit].sha256),
      wasm: await pinned(\`\${circuit}.wasm\`, CIRCUIT_SHA256.wasm[circuit]),
    }),
  });`}</code>
      </pre>
      <p>
        Groth16 is still how the Robinhood Chain and Tempo testnets (development
        keys), Ethereum Sepolia (the ceremony&apos;s final keys) and the old
        mainnet vaults check proofs. For those,{" "}
        <code>circuitArtifactUrls(circuit, chainId)</code> returns the{" "}
        <code>{"{ wasm, zkey }"}</code> URLs with the right key set. In the{" "}
        <strong>browser</strong> pass them to <code>artifactProver</code>; in{" "}
        <strong>node</strong>, download them first, check them against{" "}
        <code>CIRCUIT_SHA256</code> and pass the file paths. A proof made with
        the wrong key set does not verify.
      </p>
      <pre>
        <code>{`import { artifactProver, circuitArtifactUrls } from "@gloamtrade/sdk";

artifactProver(circuitArtifactUrls("shield", 46630));  // dev keys, Robinhood Chain testnet`}</code>
      </pre>

      <h2>3. Shield your first note</h2>
      <p>
        <code>buildShieldBoundIntent</code> does the private half: it mints a note
        (a Poseidon commitment binding your secret to the amount and asset) and
        generates the shield proof. You sign the resolved call. The{" "}
        <code>note.secret</code> it returns is your only spend authority, so persist
        it. On mainnet, tokens such as USDG on Robinhood Chain need an approval
        first, so you approve the token before the deposit.
      </p>
      <pre>
        <code>{`import {
  mainnetNetwork, pqNetwork, buildShieldBoundIntent,
  RH_MAINNET_USDG, gloamReadTransport,
} from "@gloamtrade/sdk";
import { createWalletClient, createPublicClient, http, parseUnits, erc20Abi } from "viem";
import { privateKeyToAccount } from "viem/accounts";

// Robinhood Chain mainnet, pointed at its post-quantum vault
const rh = mainnetNetwork("robinhood");
if (!rh) throw new Error("Robinhood Chain mainnet pool not published yet");
const net = pqNetwork(rh);   // net.pool is the new vault, net.proofSystem === "pq"

const account = privateKeyToAccount(process.env.PRIVATE_KEY as \`0x\${string}\`);
const wallet = createWalletClient({ account, chain: net.chain, transport: http(net.rpcUrl) });
// reads at the chain head, old logs from the network's full-history RPC where it names one
const publicClient = createPublicClient({ chain: net.chain, transport: gloamReadTransport(net) });

const amount = parseUnits("25", 6);   // 25 USDG (6 decimals); readDepositLimit gives the vault's live limit

// mint the note + make the post-quantum shield proof (pqProve from step 2)
const intent = await buildShieldBoundIntent({
  chainId: net.chainId,
  poolAddress: net.pool,
  asset: RH_MAINNET_USDG,
  amountWei: amount,
  prover: pqProve("shield"),
});

// the pool pulls USDG with transferFrom, so approve it first
const approval = await wallet.writeContract({
  address: RH_MAINNET_USDG, abi: erc20Abi, functionName: "approve", args: [net.pool, amount],
});
await publicClient.waitForTransactionReceipt({ hash: approval });

// sign + broadcast shieldBound(asset, amount, commitment, proof)
const hash = await wallet.writeContract({
  address: intent.exec.poolAddress,
  abi: SHIELD_BOUND_ABI,
  functionName: intent.exec.fn,   // "shieldBound"
  args: intent.exec.args,
  value: intent.exec.valueWei,    // 0n for tokens
});

// PERSIST THIS. Losing it loses the funds.
saveSecret(intent.note.commitment, intent.note.secret);`}</code>
      </pre>
      <p>The minimal ABI fragment for the one call you make:</p>
      <pre>
        <code>{`const SHIELD_BOUND_ABI = [{
  type: "function",
  name: "shieldBound",
  stateMutability: "payable",
  inputs: [
    { name: "asset", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "commitment", type: "bytes32" },
    { name: "proof", type: "bytes" },
  ],
  outputs: [],
}] as const;`}</code>
      </pre>
      <p>
        <strong>Other mainnets, same code.</strong> On Tempo, use{" "}
        <code>pqNetwork(mainnetNetwork(&quot;tempo&quot;)!)</code> with{" "}
        <code>TEMPO_USDCE</code>; on Base, <code>mainnetNetwork(&quot;base&quot;)</code>{" "}
        with <code>BASE_USDC</code>; on Ethereum,{" "}
        <code>mainnetNetwork(&quot;ethereum&quot;)</code> with{" "}
        <code>ETHEREUM_USDC</code>, each through <code>pqNetwork</code>. For USDT
        on Ethereum, send the approvals <code>approvalSteps</code> gives you:
        Tether&apos;s token clears an old approval to zero first.
      </p>
      <p id="native-hype">
        <strong>A native coin: HYPE on Elysium.</strong> Pass{" "}
        <code>NATIVE_ASSET</code> as the asset, skip the approval, and send the
        amount as <code>value</code> (<code>intent.exec.valueWei</code>). Pass a{" "}
        <code>client</code> too: the SDK then reads the vault&apos;s live limit for
        the asset, so it follows a limit change without a new release. HYPE takes
        up to 12 per deposit; KNTQ (<code>ELYSIUM_MAINNET_KNTQ</code>) goes in like
        any token. With a <code>client</code> this works from 0.14.0; from 0.14.1
        the SDK also lists HYPE and KNTQ for Elysium without one.
      </p>
      <pre>
        <code>{`import { mainnetNetwork, pqNetwork, buildShieldBoundIntent, NATIVE_ASSET } from "@gloamtrade/sdk";
import { parseEther } from "viem";

const net = pqNetwork(mainnetNetwork("elysium")!);   // the new vault, gas in HYPE
// wallet and publicClient as above, on net.chain

const intent = await buildShieldBoundIntent({
  chainId: net.chainId,
  poolAddress: net.pool,
  client: publicClient,          // reads the live HYPE limit
  asset: NATIVE_ASSET,
  amountWei: parseEther("1"),    // 1 HYPE
  prover: pqProve("shield"),
});

const hash = await wallet.writeContract({
  address: intent.exec.poolAddress,
  abi: SHIELD_BOUND_ABI,
  functionName: intent.exec.fn,
  args: intent.exec.args,
  value: intent.exec.valueWei,   // the HYPE goes in here
});
saveSecret(intent.note.commitment, intent.note.secret);`}</code>
      </pre>
      <p>
        <strong>Practice on testnet.</strong> On Base Sepolia, use{" "}
        <code>pqNetwork(testnetNetwork(&quot;base&quot;)!)</code> with{" "}
        <code>BASE_SEPOLIA_USDC</code>: the mainnet vault and post-quantum
        proofs, with test funds, so the code above runs with only the network and asset changed. On Robinhood
        Chain testnet (<code>GLOAM_NETWORKS.robinhood</code>,{" "}
        <code>46630</code>) the vault still checks Groth16 proofs with development
        keys: prove with{" "}
        <code>artifactProver(circuitArtifactUrls(&quot;shield&quot;, net.chainId))</code>,
        and either shield test ETH (leave out <code>asset</code>, skip the
        approve, and the deposit goes in <code>valueWei</code>) or test USDG
        (<code>RH_USDG</code>). <code>GLOAM_NETWORKS.tempo</code> works the same way.
      </p>

      <h2>4. Confirm it landed</h2>
      <p>
        The deposit inserts your commitment as a leaf in the pool&apos;s Merkle
        tree. Check membership directly, with no index and no backend:
      </p>
      <pre>
        <code>{`const seen = await publicClient.readContract({
  address: intent.exec.poolAddress,
  abi: [{ type: "function", name: "commitmentSeen", stateMutability: "view",
    inputs: [{ name: "c", type: "bytes32" }], outputs: [{ type: "bool" }] }],
  functionName: "commitmentSeen",
  args: [intent.note.commitment],
});
// seen === true  ->  you hold a private balance`}</code>
      </pre>
      <p>
        That is a real shielded balance. Nobody can tell it is yours or spend it
        without <code>note.secret</code>.
      </p>

      <h2>5. Cash out</h2>
      <p>
        To exit, rebuild the tree from chain, prove membership, and unshield.{" "}
        <code>syncTree</code> replays every leaf-inserting event in order (so the
        root matches even after transfers); <code>buildUnshieldIntent</code>{" "}
        builds the witness and proof. The amount, asset, and recipient become
        public on exit; the source note stays unlinkable via the nullifier. On
        mainnet a cash out costs {CASH_OUT_FEE_PERCENT}: <code>cashOutFee(amount)</code> is what
        the pool keeps.
      </p>
      <pre>
        <code>{`import { buildUnshieldIntent, syncTree, cashOutFee } from "@gloamtrade/sdk";

// rebuild the pool tree, then get this note's membership path by commitment
const synced = await syncTree(publicClient, { pool: net.pool, fromBlock: net.deployBlock });
const path = await synced.pathForCommitment(intent.note.commitment);
if (!path) throw new Error("note not found in the tree yet");

const exit = await buildUnshieldIntent({
  chainId: net.chainId,
  poolAddress: net.pool,
  asset: RH_MAINNET_USDG,
  secretHex: intent.note.secret,
  amountWei: amount,
  to: account.address,
  path,
  prove: pqProve("unshield"),
});

// mainnet: the pool keeps cashOutFee(amount), ${CASH_OUT_FEE_PERCENT}, and pays the rest to "to"
console.log("fee", cashOutFee(amount));

await wallet.writeContract({
  address: exit.exec.poolAddress,
  abi: unshieldAbi,
  functionName: exit.exec.fn,     // "unshield"
  args: exit.exec.args,
});`}</code>
      </pre>
      <p>
        <strong>A note made before the move</strong> sits in the old vault
        (<code>net.legacyPool</code>), which checks Groth16 proofs with the
        ceremony&apos;s final keys. Cash it out there (sync that vault&apos;s
        tree, prove with{" "}
        <code>artifactProver(circuitArtifactUrls(&quot;unshield&quot;, net.chainId))</code>),
        or move it to the new vault in one transaction with{" "}
        <code>buildVaultMove</code> through <code>net.moveRouter</code>. The old
        vault&apos;s cash-out fee comes off a move.
      </p>

      <h2>Where to go next</h2>
      <ul>
        <li>
          <Link href="/docs/sdk/reference">API reference</Link>: every builder,
          the network helpers, the note and prover primitives, merkle, rates,
          and constants.
        </li>
        <li>
          <Link href="/docs/private-pay">Private pay</Link>: send inside the
          vault to a receive tag with <code>buildPrivateSendIntent</code>.
        </li>
        <li>
          <Link href="/docs/sdk/disclosure">Selective disclosure</Link>: prove
          one balance to a chosen party, revealing nothing else.
        </li>
        <li>
          <Link href="/docs/agents">Build a private agent</Link>: the same core,
          server-side, under policy.
        </li>
      </ul>

      <h2>Honesty</h2>
      <p>
        Every mainnet vault checks post-quantum proofs, with no trusted setup,
        under deposit limits. The old vaults, which hold notes made before the
        move, check Groth16 proofs with the final keys from the 13-contributor
        ceremony. Kann Audits reviewed the vault contracts (
        <Link href="/security">report, 1 November 2026</Link>) and found no Critical, High or Medium issues; the new
        vaults run the same contract code, but their post-quantum verifiers and
        move routers came later and were not part of that review. The Robinhood
        Chain and Tempo testnets run on dev-ceremony keys with test funds. Everything here is real: real proofs,
        real on-chain state, no mocks. Private swaps run in the app and the
        SDK (<Link href="/docs/private-swaps">private swaps</Link>), and hide who
        swapped, not the tokens or the amounts.
        {swapsPausedForMove() ? " They are paused while balances move to the post-quantum vaults." : ""} The old
        sealed trade is retired. See{" "}
        <Link href="/docs/production">the production gate</Link>.
      </p>
    </DocsLayout>
  );
}
