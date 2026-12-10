# Arc mainnet deploy settings (DEPLOY-ARC.md). Arc is born post-quantum: its one vault is the
# post-quantum vault, with no old vault and no move router. Set RPC_URL first, then source this
# from contracts/ before each step that sends, naming the step:
#   export RPC_URL=...                      an Arc mainnet RPC. https://rpc.mainnet.arc.io works
#                                           (a keyed one is fine too: it stays in this shell).
#   source arc-mainnet-env.sh poseidon      step 5, PoseidonT3: the deployer's next nonce must be 0
#   source arc-mainnet-env.sh verifiers     step 6, pq-core's verifiers: nonce 1 (17 transactions)
#   source arc-mainnet-env.sh vault         step 7, the vault: nonce 18 (14 transactions)
#
# Every step first checks what is Arc's own: the RPC is chain 5042, the ERC-20 at
# 0x3600000000000000000000000000000000000000 answers USDC with 6 decimals, and the Gloam Owner
# Safe 0x8E74b2b85b40f36771f92392b42BBaeacDC75507 is on Arc (step 1) with its three signers at
# 2 of 3: it is the plan's guard controller, and the vault deploy refuses a controller with no code.
# The verifiers and vault steps then source pq-env.sh arc-mainnet, which checks the circuit check
# (step 3, contracts/pq-circuits-check.txt), the verifiers' code and the plan
# (deployments/pq-plan.json, arc-mainnet: USDC alone through its ERC-20, no limit, the 0.5% fee
# to the treasury). The vault step takes the verifiers from step 6's broadcast record
# (broadcast/DeployPQVerifiers.s.sol/5042/run-latest.json), else from the plan, unless
# PQ_SHIELD_VERIFIER, PQ_UNSHIELD_VERIFIER and PQ_TRANSFER_VERIFIER are set already.
# The key is read hidden, so it lands in no file and no shell history. It sends nothing.
[ -f foundry.toml ] && [ -f script/DeployArcMainnet.s.sol ] && [ -f pq-env.sh ] || { echo "STOP: source this from the contracts/ folder."; return 1 2>/dev/null || exit 1; }
ARC_STEP="${1:-}"
case "$ARC_STEP" in
  poseidon) _want_nonce=0 ;;
  verifiers) _want_nonce=1 ;;
  vault) _want_nonce=18 ;;
  *) echo "STOP: name the step: source arc-mainnet-env.sh poseidon | verifiers | vault (see the top of this file)."; return 1 2>/dev/null || exit 1 ;;
esac
if [ -z "${RPC_URL:-}" ]; then
  echo "STOP: set RPC_URL first (see the top of this file)."
  return 1 2>/dev/null || exit 1
fi
export PATH="$HOME/.foundry/bin:/Users/duke/.nvm/versions/node/v24.11.1/bin:$PATH" FOUNDRY_DISABLE_NIGHTLY_WARNING=1
export CHAIN=5042

ARC_USDC=0x3600000000000000000000000000000000000000
ARC_SAFE=0x8E74b2b85b40f36771f92392b42BBaeacDC75507
ARC_PLANNED_DEPLOYER=0xec9993765e249e8e9DC677B7BCB61F78b31c6b60
export ARC_USDC

_stop() { echo "STOP: $*"; unset _chain _sym _dec _owners _thr _want_nonce _nonce _gp _run _v _a; }

_chain=$(cast chain-id --rpc-url "$RPC_URL" 2>/dev/null)
if [ "$_chain" != 5042 ]; then
  _stop "$RPC_URL answers chain id '${_chain:-nothing}', not 5042 (Arc mainnet)."
  return 1 2>/dev/null || exit 1
fi
_sym=$(cast call "$ARC_USDC" 'symbol()(string)' --rpc-url "$RPC_URL" 2>/dev/null | tr -d '"')
_dec=$(cast call "$ARC_USDC" 'decimals()(uint8)' --rpc-url "$RPC_URL" 2>/dev/null)
if [ "$_sym" != USDC ] || [ "$_dec" != 6 ]; then
  _stop "$ARC_USDC answers symbol '${_sym:-nothing}' and decimals '${_dec:-nothing}', not USDC with 6."
  return 1 2>/dev/null || exit 1
fi
if [ "$(cast code "$ARC_SAFE" --rpc-url "$RPC_URL" 2>/dev/null)" = 0x ]; then
  _stop "the Gloam Owner Safe $ARC_SAFE is not on Arc yet: replay it first (DEPLOY-ARC.md step 1)."
  return 1 2>/dev/null || exit 1
fi
_owners=$(cast call "$ARC_SAFE" 'getOwners()(address[])' --rpc-url "$RPC_URL" 2>/dev/null | tr -d ' ')
_thr=$(cast call "$ARC_SAFE" 'getThreshold()(uint256)' --rpc-url "$RPC_URL" 2>/dev/null)
if [ "$_owners" != "[0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8,0x0b827E40443579391F7Df83A563A276Ce8d8C4df,0xf9B744fC1E018bf82Dc84Be7A9AD2b34A2DeD3d7]" ] || [ "$_thr" != 2 ]; then
  _stop "the Safe on Arc has owners ${_owners:-?} and threshold ${_thr:-?}, not the three Gloam Owner signers at 2 of 3."
  return 1 2>/dev/null || exit 1
fi
echo "Arc:         chain 5042, USDC $ARC_USDC with 6 decimals, the Safe on Arc with its three signers at 2 of 3"
# deploy-poseidon.mjs refuses unless the RPC is chain 5042 and the deployer's next nonce is this one.
export EXPECT_CHAIN_ID=5042 EXPECT_DEPLOYER_NONCE=${EXPECT_DEPLOYER_NONCE:-0}

if [ "$ARC_STEP" = poseidon ]; then
  printf "Deployer private key (hidden, then Enter): "
  read -rs DEPLOYER_PK
  echo
  export DEPLOYER_PK
  export DEPLOYER=$(printf "%s" "$DEPLOYER_PK" | grep -Eq "^(0x)?[0-9a-fA-F]{64}$" && cast wallet address --private-key "$DEPLOYER_PK" 2>/dev/null)
  if ! printf "%s" "$DEPLOYER" | grep -Eq "^0x[0-9a-fA-F]{40}$"; then
    unset DEPLOYER_PK DEPLOYER
    _stop "that is not a private key. Source this again."
    return 1 2>/dev/null || exit 1
  fi
  _gp=$(cast gas-price --rpc-url "$RPC_URL")
  echo "deployer:    $DEPLOYER   $ARC_PLANNED_DEPLOYER for the planned addresses"
  echo "balance:     $(cast balance "$DEPLOYER" --rpc-url "$RPC_URL" --ether) USDC (Arc's gas coin)   see DEPLOY-ARC.md step 2"
  echo "gas price:   $(cast to-unit "$_gp" gwei) gwei"
fi
if [ "$ARC_STEP" = verifiers ]; then
  source pq-env.sh arc-mainnet verifiers || { unset _chain _sym _dec _owners _thr _want_nonce; return 1 2>/dev/null || exit 1; }
fi
if [ "$ARC_STEP" = vault ]; then
  # The verifiers step 6 deployed: its broadcast record first, else the plan's addresses.
  _run=broadcast/DeployPQVerifiers.s.sol/5042/run-latest.json
  for _v in Shield:PQ_SHIELD_VERIFIER Unshield:PQ_UNSHIELD_VERIFIER Transfer:PQ_TRANSFER_VERIFIER; do
    _a=$(eval echo "\${${_v#*:}:-}")
    if [ -z "$_a" ] && [ -f "$_run" ]; then
      _a=$(jq -r --arg n "PQ${_v%%:*}Verifier" '[.transactions[] | select(.transactionType=="CREATE" and .contractName==$n)][0].contractAddress // empty' "$_run")
    fi
    if [ -z "$_a" ]; then
      _a=$(jq -r --arg n "PQ${_v%%:*}Verifier" '.networks["arc-mainnet"].plan[$n]' deployments/pq-plan.json)
    fi
    export "${_v#*:}=$(cast to-check-sum-address "$_a")"
  done
  source pq-env.sh arc-mainnet || { unset _chain _sym _dec _owners _thr _want_nonce _run _v _a; return 1 2>/dev/null || exit 1; }
fi

_nonce=$(cast nonce "$DEPLOYER" --rpc-url "$RPC_URL")
echo "nonce:       $_nonce   must be $_want_nonce for this step (DEPLOY-ARC.md, the plan)"
if [ "$(echo "$DEPLOYER" | tr A-F a-f)" != "$(echo "$ARC_PLANNED_DEPLOYER" | tr A-F a-f)" ] || [ "$_nonce" != "$_want_nonce" ]; then
  echo "NOTE: not the planned deployer at nonce $_want_nonce: every contract lands somewhere other than the"
  echo "      plan's table. That is safe (arc-mainnet-after-deploy.sh reads the real addresses from the"
  echo "      broadcast records), but stop here if you did not mean it: something else was sent from this key."
fi
case "$ARC_STEP" in
  poseidon) echo "Ready for step 5: node circuits/scripts/deploy-poseidon.mjs" ;;
  verifiers) echo "Ready for step 6: forge script \$PQ_SCRIPT --rpc-url \$RPC_URL (the dry run first)" ;;
  vault) echo "Ready for step 7: forge script \$PQ_SCRIPT --rpc-url \$RPC_URL (the dry run first)" ;;
esac
unset _chain _sym _dec _owners _thr _want_nonce _nonce _gp _run _v _a
