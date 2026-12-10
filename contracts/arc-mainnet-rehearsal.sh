#!/bin/bash
# The whole Arc runbook (DEPLOY-ARC.md) on a local anvil fork of Arc mainnet, with no key:
# anvil sends as any address, so the planned deployer 0xec99...6b60 deploys at its live nonce,
# the Safe accepts the guard as itself, and nothing ever reaches the real chain. Run it before
# the real deploy, from contracts/:
#   ./arc-mainnet-rehearsal.sh
# Optional: FORK_URL (default Arc's public RPC), PORT (default 8542), FORK_BLOCK (default five
# blocks behind the head, so every node behind FORK_URL already has it), DEPLOYER_FUND (USDC the
# deployer starts with, default 5: what DEPLOY-ARC.md step 2 says to send).
# Arc's gas coin is USDC (18 decimals natively), so every balance and cost below is in USDC.
#
# It needs step 3's circuit check, contracts/pq-circuits-check.txt (the deploy scripts read no
# other file): packages/pq-prover/scripts/check-circuits.sh --recompile, with circom 2.1.9 and
# circomlib 2.0.5. Without the file it stops and says so.
#
# It runs, in order: the Safe replay (step 1), PoseidonT3 (step 5), pq-core's verifiers (step 6),
# the vault (step 7), the memo board (step 8), GloamProofStage (step 9), the read-back before the
# Safe accepts (it must stop and write nothing), the Safe's acceptController (step 10), then the
# read-back (step 11) into a scratch folder, so the repo's broadcast/, deployments/ and
# packages/sdk/src/arc.ts are left as they are. It checks every contract lands at the address
# deployments/pq-plan.json plans (arc-mainnet.plan), that no transaction's gas limit is over
# Arc's per-transaction cap (16,777,216), and prints the gas each step used and its cost at the
# fork's gas price.
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$HOME/.foundry/bin:/Users/duke/.nvm/versions/node/v24.11.1/bin:$PATH" FOUNDRY_DISABLE_NIGHTLY_WARNING=1

FORK_URL=${FORK_URL:-https://rpc.mainnet.arc.io}
PORT=${PORT:-8542}
RPC=http://127.0.0.1:$PORT
DEPLOYER=0xec9993765e249e8e9DC677B7BCB61F78b31c6b60
SAFE=0x8E74b2b85b40f36771f92392b42BBaeacDC75507
OWNER=0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8
# Arc's per-transaction gas cap (EIP-7825, active from Arc's genesis).
TX_GAS_CAP=16777216
PLAN=deployments/pq-plan.json
planned() { jq -r --arg n "$1" '.networks["arc-mainnet"].plan[$n]' "$PLAN"; }
lc() { tr '[:upper:]' '[:lower:]' <<<"$1"; }

if ! grep -q "^ALL OK: circuit data equals circom's R1CS" pq-circuits-check.txt 2>/dev/null; then
  echo "STOP: no passing contracts/pq-circuits-check.txt. Step 3 first, from the repo root:" >&2
  echo "  packages/pq-prover/scripts/check-circuits.sh --recompile | tee contracts/pq-circuits-check.txt" >&2
  exit 1
fi

WORK=$(mktemp -d)
ANVIL=""
trap '[ -n "$ANVIL" ] && kill $ANVIL 2>/dev/null || true; rm -rf "$WORK"' EXIT

LIVE=$(cast block-number --rpc-url "$FORK_URL")
FORK_BLOCK=${FORK_BLOCK:-$((LIVE - 5))}
anvil --fork-url "$FORK_URL" --fork-block-number "$FORK_BLOCK" --port "$PORT" --auto-impersonate --silent &
ANVIL=$!
for _ in $(seq 1 60); do cast chain-id --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 1; done
[ "$(cast chain-id --rpc-url "$RPC")" = 5042 ] || { echo "STOP: the fork is not chain 5042." >&2; exit 1; }
GP=$(cast gas-price --rpc-url "$FORK_URL")
echo "fork of Arc at block $(cast block-number --rpc-url "$RPC") (head $LIVE), live gas price $(cast to-unit "$GP" gwei) gwei"
[ "$(cast nonce $DEPLOYER --rpc-url "$RPC")" = 0 ] || echo "note  the deployer's nonce is not 0 on Arc: the planned addresses will not hold"
# The deployer gets exactly what DEPLOY-ARC.md step 2 says to fund it with, so the rehearsal
# shows that is enough; the owner wallet, which sends the Safe replay, gets a little too.
DEPLOYER_FUND=${DEPLOYER_FUND:-5}
cast rpc anvil_setBalance "$DEPLOYER" "$(cast to-hex "$(cast to-wei "$DEPLOYER_FUND")")" --rpc-url "$RPC" >/dev/null
cast rpc anvil_setBalance "$OWNER" "$(cast to-hex "$(cast to-wei 1)")" --rpc-url "$RPC" >/dev/null
TOTAL_GAS=0
# Adds a transaction's gas to TOTAL_GAS and leaves it in G (no subshell, so the total keeps it).
used() { G=$(cast receipt "$1" gasUsed --rpc-url "$RPC"); G=$(cast to-dec "$G" 2>/dev/null || echo "$G"); TOTAL_GAS=$((TOTAL_GAS + G)); }
cost() { python3 -c "print(f'{$1 * $GP / 1e18:.4f}')"; }
# cast send on the fork, as an unlocked address: prints the hash, and stops unless the receipt
# says the transaction succeeded (cast's JSON has no "success": its receipt's status is 0x1).
sent() {
  local out
  # options first: after --create <code> cast reads everything as constructor arguments
  out=$(cast send --unlocked --rpc-url "$RPC" --json "$@") || { echo "STOP: cast send failed." >&2; exit 1; }
  jq -e '(.status // .data.status) == "0x1"' <<<"$out" >/dev/null || { echo "STOP: a transaction did not succeed on the fork: $(jq -c '{status, transactionHash}' <<<"$out")" >&2; exit 1; }
  jq -r '.transactionHash // .data.transactionHash' <<<"$out"
}
# A forge run on the fork: every receipt succeeded, every gas limit under Arc's cap; leaves the
# run's gas in G and its largest gas limit and gas used in BIG_LIMIT and BIG_USED.
forged() { # run-json
  local run=$1 bad over
  bad=$(jq -r '[.receipts[] | select(.status != "0x1")] | length' "$run")
  [ "$bad" = 0 ] || { echo "STOP: $bad transaction(s) in $run did not succeed on the fork." >&2; exit 1; }
  BIG_LIMIT=$(jq -r '[.transactions[].transaction.gas | ltrimstr("0x")] | map(if test("^[0-9a-f]+$") then . else "0" end) | .[]' "$run" | while read -r h; do echo $((16#$h)); done | sort -n | tail -1)
  over=$(( BIG_LIMIT > TX_GAS_CAP ))
  [ "$over" = 0 ] || { echo "STOP: a transaction in $run has gas limit $BIG_LIMIT, over Arc's cap $TX_GAS_CAP." >&2; exit 1; }
  local sum=0 big=0
  for h in $(jq -r '.receipts[].transactionHash' "$run"); do used "$h"; sum=$((sum + G)); [ "$G" -gt "$big" ] && big=$G; done
  G=$sum; BIG_USED=$big
}
at() { # name address
  local want; want=$(planned "$1")
  if [ "$(lc "$2")" = "$(lc "$want")" ]; then echo "$1 $(cast to-check-sum-address "$2") (planned)"; else echo "STOP: $1 landed at $2, the plan says $want." >&2; exit 1; fi
}
created() { jq -r --arg n "$2" --argjson i "${3:-0}" '[.transactions[] | select(.transactionType=="CREATE" and .contractName==$n)][$i].contractAddress // empty' "$1"; }

export DEPLOYER DEPLOYER_PK="" GLOAM_ALLOW_REDEPLOY=0 FOUNDRY_BROADCAST="$WORK/broadcast"
fscript() { # log script args...
  local log=$1; shift
  forge script "$@" --rpc-url "$RPC" --broadcast --slow --unlocked --sender "$DEPLOYER" > "$WORK/$log" 2>&1 || { tail -30 "$WORK/$log" >&2; echo "STOP: $* failed on the fork." >&2; exit 1; }
}

# Step 1: the Safe, from its creation calldata, sent by anyone (here the owner wallet).
FACTORY=$(jq -r .factory test/fixtures/arc-safe-replay.json)
DATA=$(jq -r .calldata test/fixtures/arc-safe-replay.json)
TX=$(sent "$FACTORY" "$DATA" --from "$OWNER")
used "$TX"
[ "$(cast code $SAFE --rpc-url "$RPC")" != 0x ] || { echo "STOP: the Safe replay did not create 0x8E74...5507." >&2; exit 1; }
echo "ok    step 1   Safe $SAFE: owners $(cast call $SAFE 'getOwners()(address[])' --rpc-url "$RPC"), threshold $(cast call $SAFE 'getThreshold()(uint256)' --rpc-url "$RPC"); gas $G ($(cost $G) USDC)"

# Step 5: PoseidonT3, the deployer's first transaction.
POSEIDON_CODE=$(jq -r .bytecode test/fixtures/Poseidon2.json)
TX=$(sent --from "$DEPLOYER" --create "$POSEIDON_CODE")
used "$TX"
echo "ok    step 5   $(at PoseidonT3 "$(cast receipt "$TX" contractAddress --rpc-url "$RPC")"); gas $G ($(cost $G) USDC)"

# Step 6: pq-core's verifiers, 17 transactions.
fscript verifiers.log script/DeployPQVerifiers.s.sol:DeployPQVerifiers
VRUN="$WORK/broadcast/DeployPQVerifiers.s.sol/5042/run-latest.json"
forged "$VRUN"
echo "ok    step 6   $(jq '.transactions | length' "$VRUN") transactions; gas $G ($(cost $G) USDC), largest $BIG_USED (limit $BIG_LIMIT, cap $TX_GAS_CAP)"
echo "               $(at PQDataStore "$(created "$VRUN" PQDataStore)")"
for c in Shield Unshield Transfer; do echo "               $(at "PQ${c}Verifier" "$(created "$VRUN" "PQ${c}Verifier")")"; done
export PQ_SHIELD_VERIFIER=$(created "$VRUN" PQShieldVerifier) PQ_UNSHIELD_VERIFIER=$(created "$VRUN" PQUnshieldVerifier) PQ_TRANSFER_VERIFIER=$(created "$VRUN" PQTransferVerifier)

# Step 7: the vault, 14 transactions, born guarded, no move router.
fscript vault.log script/DeployArcMainnet.s.sol:DeployArcMainnet
grep -q "no old vault: born post-quantum, no move router" "$WORK/vault.log" || { tail -30 "$WORK/vault.log" >&2; exit 1; }
RUN="$WORK/broadcast/DeployArcMainnet.s.sol/5042/run-latest.json"
forged "$RUN"
echo "ok    step 7   $(jq '.transactions | length' "$RUN") transactions; gas $G ($(cost $G) USDC), largest $BIG_USED (limit $BIG_LIMIT)"
POOL=$(created "$RUN" ShieldPoolPayments)
GUARD=$(created "$RUN" VaultOwnerGuardArc)
echo "               $(at PQInputCheckShield "$(created "$RUN" PQInputCheck 0)")"
echo "               $(at PQInputCheckUnshield "$(created "$RUN" PQInputCheck 1)")"
echo "               $(at PQInputCheckTransfer "$(created "$RUN" PQInputCheck 2)")"
echo "               $(at DualProofVerifier "$(created "$RUN" DualProofVerifier)")"
echo "               $(at ShieldPoolPayments "$POOL")"
echo "               $(at VaultOwnerGuardArc "$GUARD")"

# Step 8: the memo board.
fscript memo.log script/DeployGloamPayMemo.s.sol:DeployGloamPayMemo
MRUN="$WORK/broadcast/DeployGloamPayMemo.s.sol/5042/run-latest.json"
forged "$MRUN"
echo "ok    step 8   $(at GloamPayMemo "$(jq -r '.transactions[0].contractAddress' "$MRUN")"); gas $G ($(cost $G) USDC)"

# Step 9: GloamProofStage through the CREATE2 deployer.
fscript stage.log script/DeployProofStage.s.sol:DeployProofStage
SRUN="$WORK/broadcast/DeployProofStage.s.sol/5042/run-latest.json"
STAGE=$(planned GloamProofStage)
[ "$(cast code "$STAGE" --rpc-url "$RPC")" != 0x ] || { echo "STOP: GloamProofStage is not at $STAGE." >&2; exit 1; }
if [ -f "$SRUN" ]; then forged "$SRUN"; else G=0; fi
echo "ok    step 9   GloamProofStage $STAGE (the same address on every chain); gas $G ($(cost $G) USDC)"

# Step 11 before step 10 must stop: nothing is switched on while the deployer still runs the guard.
cp ../packages/sdk/src/arc.ts "$WORK/arc-early.ts"
cp "$PLAN" "$WORK/plan-early.json"
if early=$(RPC_URL=$RPC DEPLOYER=$DEPLOYER BROADCAST_DIR="$WORK/broadcast" OUT="$WORK/early.json" PLAN_OUT="$WORK/plan-early-out.json" SDK_ARC="$WORK/arc-early.ts" ./arc-mainnet-after-deploy.sh 2>&1); then
  echo "STOP: the read-back passed before the Safe accepted the guard." >&2; exit 1
fi
grep -q "has not called acceptController" <<<"$early" || { echo "$early" | tail -5 >&2; echo "STOP: the early read-back stopped for another reason." >&2; exit 1; }
cmp -s ../packages/sdk/src/arc.ts "$WORK/arc-early.ts" && [ ! -e "$WORK/early.json" ] && [ ! -e "$WORK/plan-early-out.json" ] || { echo "STOP: the early read-back wrote something." >&2; exit 1; }
echo "ok    step 11 before step 10 stops and writes nothing"

# Step 10: the Safe accepts the guard (on chain: a 2 of 3 Safe transaction, data 0x9bc21c0c, whose
# gas the signer who executes it pays; here the fork sends as the Safe, so it holds the gas).
cast rpc anvil_setBalance "$SAFE" "$(cast to-hex "$(cast to-wei 1)")" --rpc-url "$RPC" >/dev/null
TX=$(sent "$GUARD" 0x9bc21c0c --from "$SAFE")
used "$TX"
echo "ok    step 10  the Safe accepted the guard; gas $G"

echo "total gas $TOTAL_GAS, $(cost $TOTAL_GAS) USDC at $(cast to-unit "$GP" gwei) gwei"
echo "the deployer, funded with $DEPLOYER_FUND USDC, has $(cast balance "$DEPLOYER" --rpc-url "$RPC" --ether) USDC left"

# Step 11: the read-back, into the scratch folder.
cp ../packages/sdk/src/arc.ts "$WORK/arc.ts"
RPC_URL=$RPC DEPLOYER=$DEPLOYER ACCEPT_CONTROLLER_TX=$TX BROADCAST_DIR="$WORK/broadcast" OUT="$WORK/arc-mainnet.json" PLAN_OUT="$WORK/pq-plan.json" SDK_ARC="$WORK/arc.ts" \
  ./arc-mainnet-after-deploy.sh
echo
echo "The SDK file the read-back wrote (scratch copy):"
grep -nE "^  (pool|deployBlock|payMemo|payMemoBlock):" "$WORK/arc.ts"
echo "The plan's arc-mainnet entry it wrote (scratch copy):"
jq -c '.networks["arc-mainnet"] | {pqVault, pqDeployBlock, pqGuard, pqVerifiers}' "$WORK/pq-plan.json"
echo
echo "Rehearsal passed. Nothing was sent to Arc; the fork is gone when this exits."
