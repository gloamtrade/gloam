# Post-quantum deploy settings (DEPLOY-PQ.md, steps 3 and 4). From contracts/, after step 1
# (pq-core's check-circuits.sh --recompile saved to contracts/pq-circuits-check.txt):
#   export RPC_URL=...                  the network's RPC (a keyed one is fine: it stays in this shell)
#   export PQ_SHIELD_VERIFIER=0x...     the hash-based verifiers on this chain (DEPLOY-PQ.md step 3)
#   export PQ_UNSHIELD_VERIFIER=0x...
#   export PQ_TRANSFER_VERIFIER=0x...
#   export PQ_MAX_PROOF_BYTES=...       optional: the largest proof the checkers pass on.
#                                       Default: twice the largest gate proof (test/fixtures/pq/*.proof).
#   source pq-env.sh <network>             step 4, the vault (needs the PQ_*_VERIFIER lines above)
#   source pq-env.sh <network> verifiers   step 3, pq-core's verifiers (needs only RPC_URL)
#
# <network> is a key of deployments/pq-plan.json: base-sepolia, ethereum-sepolia,
# robinhood-testnet, tempo-moderato, robinhood-mainnet, tempo-mainnet, base-mainnet,
# ethereum-mainnet, bnb-mainnet, elysium-mainnet, arc-mainnet. Arc (DEPLOY-ARC.md) is born
# post-quantum: no old vault (oldVaultKind none), so its vault step runs
# script/DeployArcMainnet.s.sol and its limits come from the plan alone. Source it through
# arc-mainnet-env.sh, which checks what is Arc's own first.
#
# It checks the RPC is that chain, step 1's circuit check passed, the verifiers have code, and the plan still matches
# the live old vault (its fee, its guard's controller, every asset's deposit limit; nothing to match with no old vault),
# then reads the deployer key hidden, so it lands in no file and no shell history.
# It sends nothing.
[ -f foundry.toml ] && [ -f script/DeployPQVault.s.sol ] && [ -f deployments/pq-plan.json ] || { echo "STOP: source this from the contracts/ folder."; return 1 2>/dev/null || exit 1; }
export PATH="$HOME/.foundry/bin:/Users/duke/.nvm/versions/node/v24.11.1/bin:$PATH" FOUNDRY_DISABLE_NIGHTLY_WARNING=1
PQ_NETWORK="${1:-}"
case "$PQ_NETWORK" in
  base-sepolia) PQ_CONTRACT=DeployPQVaultBaseSepolia ;;
  ethereum-sepolia) PQ_CONTRACT=DeployPQVaultEthereumSepolia ;;
  robinhood-testnet) PQ_CONTRACT=DeployPQVaultRobinhoodTestnet ;;
  tempo-moderato) PQ_CONTRACT=DeployPQVaultTempoModerato ;;
  robinhood-mainnet) PQ_CONTRACT=DeployPQVaultRobinhood ;;
  tempo-mainnet) PQ_CONTRACT=DeployPQVaultTempo ;;
  base-mainnet) PQ_CONTRACT=DeployPQVaultBase ;;
  ethereum-mainnet) PQ_CONTRACT=DeployPQVaultEthereum ;;
  bnb-mainnet) PQ_CONTRACT=DeployPQVaultBnb ;;
  elysium-mainnet) PQ_CONTRACT=DeployPQVaultElysium ;;
  arc-mainnet) PQ_CONTRACT=DeployArcMainnet ;;
  *) echo "STOP: name the network: source pq-env.sh <network> (see the top of this file)."; return 1 2>/dev/null || exit 1 ;;
esac
if [ -z "${RPC_URL:-}" ]; then
  echo "STOP: set RPC_URL first (see the top of this file)."
  return 1 2>/dev/null || exit 1
fi

# One line per field of the plan: key=value, and one asset per line as asset=<address> <per> <total> <symbol>.
_plan=$(node -e '
const p = require("./deployments/pq-plan.json").networks[process.argv[1]];
if (!p) process.exit(1);
console.log(`chainId=${p.chainId}`);
console.log(`testnet=${p.testnet}`);
console.log(`oldVault=${p.oldVault}`);
console.log(`oldVaultKind=${p.oldVaultKind}`);
console.log(`guard=${p.oldVaultGuard ?? ""}`);
console.log(`poseidon=${p.poseidon2}`);
console.log(`controller=${p.controller}`);
console.log(`controllerKind=${p.controllerKind}`);
console.log(`fee=${p.withdrawFeeBps}`);
for (const a of p.assets) console.log(`asset=${a.address} ${a.perDeposit} ${a.total} ${a.symbol}`);
' "$PQ_NETWORK") || { echo "STOP: $PQ_NETWORK is not in deployments/pq-plan.json."; return 1 2>/dev/null || exit 1; }
_get() { printf '%s\n' "$_plan" | sed -n "s/^$1=//p" | head -1; }
PQ_CHAIN=$(_get chainId)

_chain=$(cast chain-id --rpc-url "$RPC_URL" 2>/dev/null)
if [ "$_chain" != "$PQ_CHAIN" ]; then
  echo "STOP: $RPC_URL answers chain id '${_chain:-nothing}', not $PQ_CHAIN ($PQ_NETWORK)."
  return 1 2>/dev/null || exit 1
fi

PQ_STEP="${2:-vault}"
_stop=0
for _c in shield unshield transfer; do
  [ -f "test/fixtures/pq/$_c.pqc" ] && [ -f "test/fixtures/pq/$_c.proof" ] && [ -f "test/fixtures/pq/$_c.pub" ] || { echo "STOP: test/fixtures/pq/$_c.pqc, .proof or .pub is missing: pq-core's circuit data and proofs come first."; _stop=1; }
done
unset _c
# Step 1's output: the deploy scripts also refuse to send unless each verifier pins the digests it names.
if [ ! -f pq-circuits-check.txt ]; then
  echo "STOP: no pq-circuits-check.txt. Step 1 first, from the repo root: packages/pq-prover/scripts/check-circuits.sh --recompile | tee contracts/pq-circuits-check.txt"
  _stop=1
elif ! grep -q "^ALL OK: circuit data equals circom's R1CS" pq-circuits-check.txt || grep -q MISMATCH pq-circuits-check.txt; then
  echo "STOP: pq-circuits-check.txt does not end in ALL OK. Fix what it names and run step 1 again."
  _stop=1
else
  for _c in shield unshield transfer; do
    grep -q "^$_c: circom rebuild matches circuits/$_c.r1cs" pq-circuits-check.txt || { echo "STOP: pq-circuits-check.txt has no circom rebuild of $_c: run step 1 with --recompile."; _stop=1; }
  done
  unset _c
fi
if [ "$PQ_STEP" = verifiers ]; then
  # step 3: the verifiers themselves; nothing of the old vault is read yet
  if [ "$_stop" = 1 ]; then
    unset _chain _stop
    return 1 2>/dev/null || exit 1
  fi
  export PQ_NETWORK PQ_CHAIN PQ_SCRIPT="script/DeployPQVerifiers.s.sol:DeployPQVerifiers"
elif [ "$PQ_STEP" != vault ]; then
  echo "STOP: the second word is 'verifiers' (step 3) or nothing (step 4, the vault)."
  return 1 2>/dev/null || exit 1
else
  for _v in PQ_SHIELD_VERIFIER PQ_UNSHIELD_VERIFIER PQ_TRANSFER_VERIFIER; do
    _a=$(eval echo "\${$_v:-}")
    if ! [[ "$_a" =~ ^0x[0-9a-fA-F]{40}$ ]]; then
      echo "STOP: set $_v to this chain's verifier (DEPLOY-PQ.md step 3)."
      _stop=1
    elif [ "$(cast code "$_a" --rpc-url "$RPC_URL" 2>/dev/null)" = 0x ]; then
      echo "STOP: $_v $_a has no code on chain $PQ_CHAIN."
      _stop=1
    fi
  done
  if [ "$_stop" = 0 ] && { [ "$PQ_SHIELD_VERIFIER" = "$PQ_UNSHIELD_VERIFIER" ] || [ "$PQ_SHIELD_VERIFIER" = "$PQ_TRANSFER_VERIFIER" ] || [ "$PQ_UNSHIELD_VERIFIER" = "$PQ_TRANSFER_VERIFIER" ]; }; then
    echo "STOP: the three verifiers must be three different contracts, one per circuit."
    _stop=1
  fi

  # The plan against the live old vault: anything that moved since it was read stops here.
  _old=$(_get oldVault)
  _ctl=$(_get controller)
  if [ "$(_get testnet)" = false ] && [ "$(_get oldVaultKind)" != none ]; then
    _livefee=$(cast call "$_old" 'withdrawFeeBps()(uint16)' --rpc-url "$RPC_URL" 2>/dev/null)
    [ "$_livefee" = "$(_get fee)" ] || { echo "STOP: the old vault's fee reads '${_livefee:-nothing}' bps, the plan says $(_get fee)."; _stop=1; }
    _liveg=$(cast call "$_old" 'owner()(address)' --rpc-url "$RPC_URL" 2>/dev/null)
    [ "$(echo "$_liveg" | tr A-F a-f)" = "$(_get guard | tr A-F a-f)" ] || { echo "STOP: the old vault's owner is '${_liveg:-nothing}', the plan says its guard $(_get guard)."; _stop=1; }
    _livec=$(cast call "$_liveg" 'controller()(address)' --rpc-url "$RPC_URL" 2>/dev/null)
    [ "$(echo "$_livec" | tr A-F a-f)" = "$(echo "$_ctl" | tr A-F a-f)" ] || { echo "STOP: the old guard's controller is '${_livec:-nothing}', the plan says $_ctl."; _stop=1; }
  fi
  _n=0
  _drift=0
  while read -r _a _per _tot _sym; do
    [ -n "$_a" ] || continue
    _n=$((_n + 1))
    [ "$(_get oldVaultKind)" = ShieldPoolPayments ] || continue
    _live=$(cast call "$_old" 'depositLimit(address)(uint128,uint128)' "$_a" --rpc-url "$RPC_URL" 2>/dev/null | awk '{print $1}' | tr '\n' ' ')
    if [ "$_live" != "$_per $_tot " ]; then
      echo "NOTE: $_sym $_a limit on the old vault is now '${_live% }', the plan has '$_per $_tot'."
      _drift=1
    fi
  done <<<"$(printf '%s\n' "$_plan" | sed -n 's/^asset=//p')"
  if [ "$_drift" = 1 ]; then
    echo "STOP: the plan's limits differ from the old vault's. Update deployments/pq-plan.json on purpose (the new vault's limits come from it), then source this again."
    _stop=1
  fi
  if [ "$_stop" = 1 ]; then
    unset _chain _v _a _old _ctl _livefee _liveg _livec _n _drift _live _per _tot _sym
    return 1 2>/dev/null || exit 1
  fi
  if [ "$PQ_NETWORK" = arc-mainnet ]; then
    export PQ_NETWORK PQ_CHAIN PQ_SCRIPT="script/DeployArcMainnet.s.sol:$PQ_CONTRACT"
  else
    export PQ_NETWORK PQ_CHAIN PQ_SCRIPT="script/DeployPQVault.s.sol:$PQ_CONTRACT"
  fi
  export PQ_SHIELD_VERIFIER PQ_UNSHIELD_VERIFIER PQ_TRANSFER_VERIFIER
fi

printf "Deployer private key (hidden, then Enter): "
read -rs DEPLOYER_PK
echo
export DEPLOYER_PK
export DEPLOYER=$(printf "%s" "$DEPLOYER_PK" | grep -Eq "^(0x)?[0-9a-fA-F]{64}$" && cast wallet address --private-key "$DEPLOYER_PK" 2>/dev/null)
if ! printf "%s" "$DEPLOYER" | grep -Eq "^0x[0-9a-fA-F]{40}$"; then
  echo "STOP: that is not a private key. Source this again."
  unset DEPLOYER_PK DEPLOYER _chain _v _a _old _ctl _livefee _liveg _livec _n _drift _live _per _tot _sym
  return 1 2>/dev/null || exit 1
fi
echo "network:     $PQ_NETWORK (chain $PQ_CHAIN)"
echo "script:      $PQ_SCRIPT"
echo "deployer:    $DEPLOYER   nonce $(cast nonce "$DEPLOYER" --rpc-url "$RPC_URL")   balance $(cast balance "$DEPLOYER" --rpc-url "$RPC_URL" --ether)"
echo "gas price:   $(cast to-unit "$(cast gas-price --rpc-url "$RPC_URL")" gwei) gwei"
if [ "$PQ_STEP" = verifiers ]; then
  _bytes=0; _chunks=0
  for _c in shield unshield transfer; do _n=$(wc -c < "test/fixtures/pq/$_c.pqc"); _bytes=$((_bytes + _n)); _chunks=$((_chunks + (_n + 24543) / 24544)); done
  echo "writes:      pq-core's circuit data ($_bytes bytes in $_chunks data contracts) and the three verifiers"
  [ "$PQ_CHAIN" = 4217 ] || [ "$PQ_CHAIN" = 42431 ] && echo "Tempo:       add --gas-estimate-multiplier 110 to the broadcast (a data contract is 25.5M gas there, cap 30M)"
  unset _bytes _chunks _c _n
  echo "circuits:    $(sed -n 's/^\([a-z]*\) OK: blob .* encodes the \.r1cs \(0x[0-9a-f]*\) exactly.*/\1 r1cs \2/p' pq-circuits-check.txt | tr '\n' ' ')"
  echo "Ready for step 3's dry run: forge script \$PQ_SCRIPT --rpc-url \$RPC_URL"
  unset _chain _stop
  return 0 2>/dev/null || exit 0
fi
_ctl_code=$(cast code "$_ctl" --rpc-url "$RPC_URL" 2>/dev/null)
if [ "$(_get oldVaultKind)" = none ]; then
  echo "old vault:   none (born post-quantum: no move router)"
else
  echo "old vault:   $_old ($(_get oldVaultKind)), stays as it is"
fi
echo "poseidon:    $(_get poseidon)"
echo "controller:  $_ctl ($(_get controllerKind)$([ "$_ctl_code" = 0x ] && echo ", no code"))   accepts the new guard after the deploy (step 7)"
echo "fee:         $(_get fee) bps to the treasury"
if [ "$(_get oldVaultKind)" = none ]; then
  echo "assets:      $_n, limits from the plan"
else
  echo "assets:      $_n, limits as the old vault's today"
fi
echo "verifiers:   shield $PQ_SHIELD_VERIFIER, unshield $PQ_UNSHIELD_VERIFIER, transfer $PQ_TRANSFER_VERIFIER"
echo "Ready for step 5: the dry run."
unset _chain _v _a _old _ctl _livefee _liveg _livec _n _drift _live _per _tot _sym _ctl_code
