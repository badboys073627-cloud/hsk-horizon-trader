#!/usr/bin/env bash
# Full local rehearsal: local chain (chain id 133, mirroring HSK testnet) ->
# deploy demo market -> scripted market mover -> autonomous agent.
# The identical commands run against the real testnet once the agent wallet
# holds faucet tHSK; only RPC_URL changes.
set -euo pipefail
cd "$(dirname "$0")/.."

AGENT_KEY=$(cat .keys/agent.key)
DEPLOYER_KEY=$(cat .keys/deployer.key)
export DEPLOYER_KEY_FILE=.keys/deployer.key
MOVER_KEY=$(cat .keys/mover.key)
export RPC_URL=http://127.0.0.1:8545

node scripts/compile.js
./node_modules/.bin/ganache --chain.chainId 133 --server.port 8545 --logging.quiet \
  --wallet.accounts "$DEPLOYER_KEY,100000000000000000000" \
  --wallet.accounts "$AGENT_KEY,100000000000000000000" \
  --wallet.accounts "$MOVER_KEY,100000000000000000000" &
GANACHE_PID=$!
trap 'kill $GANACHE_PID 2>/dev/null || true' EXIT
sleep 3

node src/deploy.js
node src/mover.js --swaps 16 --interval 4 &
MOVER_PID=$!
node src/agent.js --ticks "${1:-30}"
wait $MOVER_PID || true
echo "LOCAL RUN COMPLETE — see logs/ and state.json"
