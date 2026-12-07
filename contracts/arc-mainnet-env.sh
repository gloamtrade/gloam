# Arc mainnet deploy settings (DEPLOY-ARC.md, step 3).
# Set RPC_URL first, then source it from contracts/:
#   export RPC_URL=...              an Arc mainnet RPC. https://rpc.mainnet.arc.io works for the deploy
#                                   (a keyed one is fine too: it stays in this shell).
#   export GUARD_CONTROLLER=0x...   optional: who runs the vault's owner guard. Default: the Gloam Owner
#                                   Safe 0x8E74b2b85b40f36771f92392b42BBaeacDC75507, replayed on Arc
#                                   first (step 1). The owner wallet 0x76b7...D4D8 with
#                                   GUARD_CONTROLLER_EOA=1 only if the Safe is not there.
#   source arc-mainnet-env.sh
#
# Arc's gas coin is USDC. The vault lists it once, through its ERC-20 view
# 0x3600000000000000000000000000000000000000 (6 decimals, read on chain here), and never
# as the native coin. The limit is written in whole USDC and turned into raw units with
# the decimals read on chain. "max" is no limit (type(uint128).max).
#   ARC_USDC_LIMITS   "max" or "<per deposit>/<total>", default max
# The key is read hidden, so it lands in no file and no shell history.
[ -f foundry.toml ] && [ -f script/DeployArcMainnet.s.sol ] || { echo "STOP: source this from the contracts/ folder."; return 1 2>/dev/null || exit 1; }
if [ -z "${RPC_URL:-}" ]; then
  echo "STOP: set RPC_URL first (see the top of this file)."
  return 1 2>/dev/null || exit 1
fi
export PATH="$HOME/.foundry/bin:/Users/duke/.nvm/versions/node/v24.11.1/bin:$PATH" FOUNDRY_DISABLE_NIGHTLY_WARNING=1
export CHAIN=5042

_chain=$(cast chain-id --rpc-url "$RPC_URL" 2>/dev/null)
if [ "$_chain" != 5042 ]; then
  echo "STOP: $RPC_URL answers chain id '${_chain:-nothing}', not 5042 (Arc mainnet)."
  unset _chain
  return 1 2>/dev/null || exit 1
fi

ARC_USDC=0x3600000000000000000000000000000000000000
ARC_SAFE=0x8E74b2b85b40f36771f92392b42BBaeacDC75507
export ARC_USDC

_sym=$(cast call "$ARC_USDC" 'symbol()(string)' --rpc-url "$RPC_URL" 2>/dev/null | tr -d '"')
_dec=$(cast call "$ARC_USDC" 'decimals()(uint8)' --rpc-url "$RPC_URL" 2>/dev/null)
if [ "$_sym" != USDC ] || [ "$_dec" != 6 ]; then
  echo "STOP: $ARC_USDC answers symbol '${_sym:-nothing}' and decimals '${_dec:-nothing}', not USDC with 6."
  unset _chain _sym _dec
  return 1 2>/dev/null || exit 1
fi

# "max", or "<per>/<total>" in whole USDC, to raw units: prints "per total".
read -r _per _total <<<"$(python3 - "${ARC_USDC_LIMITS:-max}" "$_dec" <<'PY'
import sys
spec, dec = sys.argv[1].strip().lower(), int(sys.argv[2])
MAX = 2**128 - 1
if spec == "max":
    print(MAX, MAX); sys.exit(0)
try:
    per, total = (int(x.replace("_", "").replace(",", "")) for x in spec.split("/"))
except Exception:
    print("bad"); sys.exit(0)
p, t = per * 10**dec, total * 10**dec
print("bad" if not (0 < p <= t <= MAX) else f"{p} {t}")
PY
)"
if [ "$_per" = bad ] || [ -z "$_per" ]; then
  echo "STOP: ARC_USDC_LIMITS is not \"max\" or \"<per deposit>/<total>\" in whole USDC with 0 < per <= total."
  unset _chain _sym _dec _per _total
  return 1 2>/dev/null || exit 1
fi
# USDC alone, through the ERC-20, listed in the deploy itself so it does not wait on the 3-day timelock.
export LIMIT_ASSETS="$ARC_USDC" LIMIT_PER_DEPOSIT="$_per" LIMIT_TOTAL="$_total"
# The mainnet cash-out fee since 3 Nov 2026: 0.5%, to the treasury.
export WITHDRAW_FEE_BPS=50 FEE_RECIPIENT=0xB3900ac9350903218e4c7597bAb0f008F01B30B8
# The guard owns this vault: no NEW_OWNER on this path.
unset NEW_OWNER NEW_OWNER_EOA
export GUARD_CONTROLLER="${GUARD_CONTROLLER:-$ARC_SAFE}" GUARD_CONTROLLER_EOA=${GUARD_CONTROLLER_EOA:-0}
export SCRIPT=script/DeployArcMainnet.s.sol:DeployArcMainnet

printf "Deployer private key (hidden, then Enter): "
read -rs DEPLOYER_PK
echo
export DEPLOYER_PK
export DEPLOYER=$(cast wallet address --private-key "$DEPLOYER_PK")
_nonce=$(cast nonce "$DEPLOYER" --rpc-url "$RPC_URL")
_gp=$(cast gas-price --rpc-url "$RPC_URL")

_human() { python3 -c "import sys; v=int(sys.argv[1]); d=int(sys.argv[2]); print('no limit' if v==2**128-1 else f'{v/10**d:,.0f}')" "$1" "$2"; }
echo "chain:      $_chain   must be 5042"
echo "deployer:   $DEPLOYER   0xec9993765e249e8e9DC677B7BCB61F78b31c6b60 for the planned addresses"
echo "nonce:      $_nonce   must be 0 (PoseidonT3 is the first transaction)"
echo "balance:    $(cast balance "$DEPLOYER" --rpc-url "$RPC_URL" --ether) USDC (Arc's gas coin)   see DEPLOY-ARC.md step 2"
echo "gas:        $(cast to-unit "$_gp" gwei) gwei"
echo "USDC:       $ARC_USDC, $_dec decimals, $(_human "$_per" "$_dec") per deposit, $(_human "$_total" "$_dec") in total"
echo "native:     not listed (it is the same USDC)"
_ctl_code=$(cast code "$GUARD_CONTROLLER" --rpc-url "$RPC_URL")
if [ "$_ctl_code" = 0x ]; then
  echo "controller: $GUARD_CONTROLLER is a plain wallet or not deployed   needs GUARD_CONTROLLER_EOA=1 (now $GUARD_CONTROLLER_EOA)"
  [ "$GUARD_CONTROLLER" = "$ARC_SAFE" ] && echo "            the Safe is not on Arc yet: replay it first (DEPLOY-ARC.md step 1)"
else
  _owners=$(cast call "$GUARD_CONTROLLER" 'getOwners()(address[])' --rpc-url "$RPC_URL" 2>/dev/null)
  _thr=$(cast call "$GUARD_CONTROLLER" 'getThreshold()(uint256)' --rpc-url "$RPC_URL" 2>/dev/null)
  echo "controller: $GUARD_CONTROLLER is a contract: owners ${_owners:-?}, threshold ${_thr:-?}   must be 2 of the three signers"
fi
if [ "$_nonce" != 0 ]; then
  echo "NOTE: the deployer's nonce is $_nonce, not 0: the vault will not land at 0x89d3...2164. That is safe, but the planned addresses in DEPLOY-ARC.md no longer apply."
  echo "      deploy-poseidon.mjs refuses until you set EXPECT_DEPLOYER_NONCE=$_nonce yourself."
fi
# deploy-poseidon.mjs (step 4) refuses unless the RPC is chain 5042 and the deployer's next nonce is this one.
export EXPECT_CHAIN_ID=5042 EXPECT_DEPLOYER_NONCE=${EXPECT_DEPLOYER_NONCE:-0}
# Creating ShieldVerifierFinal was about 389,744 gas on Ethereum, Base, Elysium and BNB Chain.
# A number far above it means Arc meters contract creation differently: do not broadcast.
_gas=$(cast estimate --rpc-url "$RPC_URL" --create $(forge inspect ShieldVerifierFinal bytecode) 2>/dev/null)
echo "deploy gas: ${_gas:-unknown} to create ShieldVerifierFinal   about 389,744 elsewhere"
if ! [[ "$_gas" =~ ^[0-9]+$ ]] || [ "$_gas" -gt 1000000 ]; then
  echo
  echo "################################################################################"
  echo "STOP. Creating a contract costs far more here than expected (${_gas:-no estimate})."
  echo "Do not broadcast as written. Do the dry run first and compare its gas. If there"
  echo "was no estimate at all, the RPC did not answer: source this file again."
  echo "################################################################################"
  echo
else
  echo "Ready for step 4 (PoseidonT3)."
fi
unset _chain _sym _dec _per _total _nonce _gp _gas _ctl_code _owners _thr
