#!/usr/bin/env bash
# Deploys Chip Board to Monad TESTNET (10143) from ~/.empowertours/chipboard/testnet-deployer.json.
# Run it yourself: bash script/deploy-testnet.sh   (no key is ever printed)
set -euo pipefail
cd "$(dirname "$0")/.."
RPC=https://testnet-rpc.monad.xyz
[ "$(cast chain-id --rpc-url "$RPC")" = 10143 ] || { echo "STOP: not testnet"; exit 1; }
CB_DEPLOYER_KEY=$(jq -r '.[0].private_key' ~/.empowertours/chipboard/testnet-deployer.json)
export CB_DEPLOYER_KEY
forge script script/DeployTestnet.s.sol:DeployTestnet --rpc-url "$RPC" --broadcast --slow 2>&1 \
  | grep -E "deployer|MockWMON|ChipBoard|ONCHAIN EXECUTION|Error|error" || true
unset CB_DEPLOYER_KEY
