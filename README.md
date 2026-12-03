# HSK Horizon Trader — AI Agent Trading on HSK Chain

Entry for the **HSK Chain Horizon Hackathon · Seoul** (DoraHacks, `hskchainseoul`),
**Track 1: AI Agent Trading**. Submission deadline **3 Dec 2026, 13:00 KST
(11:00 WIB)**. Demo Day 5 Dec 2026 (online pitching allowed outside Korea);
winners announced 6 Dec 2026; track pool 6,000 USDT (3,000 / 2,000 / 1,000).

## The problem

Retail traders on young DEX markets face three structural disadvantages:
prices on small pools dislocate between venues and stay dislocated, nobody
watches the book at 3 a.m., and manual trading has no enforced risk rules —
positions get oversized and stop-losses get "forgotten". An autonomous agent
with a hard risk cage solves all three: it watches every block, routes each
order to the venue where the price is best, and physically cannot place a
trade its risk engine refused.

## What this is

An autonomous trading agent for HSK Chain that trades a token pair quoted on
**two** constant-product pools at once:

- **On-chain (Solidity, compiled with solc, deployed by script):**
  - `TestERC20` — mintable test tokens (`tHSK` / `tUSD`) for the demo market.
  - `TwinPool` — an original constant-product AMM (0.3% fee) with cumulative
    price accumulation. Two instances are deployed for the same pair, so the
    market has two venues whose prices can drift apart.
  - `TwapOracle` — checkpoints pool cumulative prices and serves TWAP
    readings, so the agent's fair-value anchor cannot be moved by one trade.
  - *Why not HSKSwap?* There is no public HSKSwap deployment on the HSK
    testnet to trade against, so the demo brings its own two-venue market —
    the exact pattern the track brief describes ("a decentralized exchange
    such as HSKSwap"). The agent talks to pools through plain ERC-20/AMM
    calls and can be pointed at any Uniswap-V2-style pair.
- **Off-chain agent (Node.js + ethers v6):**
  - `src/signal.js` — a multi-factor statistical model (see below).
  - `src/risk.js` — a separate risk engine that gates **every** trade.
  - `src/agent.js` — the loop: read pools + oracle → mark to market →
    forced exits → score → risk gate → execute with slippage guard → log.
  - `src/mover.js` — a scripted "rest of the market" wallet that pushes one
    pool around in waves, creating real momentum and cross-pool spread for
    the agent to react to (a fresh testnet has no other traders).
  - `src/cli.js` — the **conversational interface** the brief asks for:
    check positions and PnL in real time, and retune size, frequency, risk
    appetite and target venues in plain commands. Changes land within one
    tick; the agent never restarts.

The "AI" is honest: a statistical multi-factor model with explicit,
inspectable factors — no LLM, no API key, no paid service anywhere.

## How the agent decides

Each tick it builds a score in [-1, +1] from four factors:

| Factor | What it measures | Effect |
|---|---|---|
| Momentum | Last price vs window mean on the reference pool, tanh-scaled | Rising market → buy pressure |
| Deviation | Spot vs TWAP gap | Spot below TWAP = dip worth buying; tempers momentum when they disagree |
| Spread | Price gap between pool A and pool B | Nudges the score and **selects the venue**: buy where base is cheapest, sell where it is richest |
| Volatility | Stdev of log returns | Never flips the sign; damps conviction so position sizing shrinks in chop |

Score ≥ threshold → buy base with quote; ≤ −threshold → sell base back.
Every fill is logged with the factor breakdown that caused it.

## Risk controls (risk.js — the agent cannot trade around a refusal)

| Rule | Balanced default |
|---|---|
| Kill switch | CLI `kill` or `control.json` — blocks all entries instantly |
| Max trade size | 10% of equity per order (orders are capped, not just rejected) |
| Max position size | 40% of equity |
| Stop-loss | Exit at −5% from average entry (checked every tick, forced) |
| Take-profit | Exit at +12% from average entry |
| Daily loss cap | Entries halt for the UTC day at −8% of day-start equity |
| Cooldown | 20 s minimum between entries |
| Slippage guard | Every swap carries `minOut` = quote × (1 − 1%) enforced on-chain |

Risk appetite presets (`conservative` / `balanced` / `aggressive`) retune the
whole table from the CLI in one command.

## Quick start — local rehearsal (zero setup, works offline)

```bash
npm install
npm test                 # 19 unit tests: signal scoring + risk engine
bash scripts/run-local.sh   # local chain (id 133) + deploy + mover + agent
node src/cli.js          # in a second terminal: status / positions / pnl / set risk aggressive
```

## Run on HSK Chain testnet

Network facts (from the official docs, https://docs.hskchain.net):
RPC `https://testnet.hsk.xyz`, chain ID **133**, explorer
https://testnet-explorer.hskchain.net, faucet https://faucet.hsk.xyz.

```bash
# 1. Fund the agent wallet with faucet tHSK (browser step — the faucet API
#    requires an HMAC-signed request + reCAPTCHA, so it cannot be claimed
#    from a headless shell):
#    agent address is printed by `node -e "console.log(new (require('ethers').Wallet)(require('fs').readFileSync('.keys/agent.key','utf8')).address)"`
# 2. Deploy the demo market + fund the mover wallet:
RPC_URL=https://testnet.hsk.xyz npm run deploy
# 3. Trade:
RPC_URL=https://testnet.hsk.xyz node src/mover.js --swaps 16 --interval 30 &
RPC_URL=https://testnet.hsk.xyz node src/agent.js
```

> **DEPLOYED ON HSK TESTNET (3 Dec 2026):** chain 133, explorer
> https://testnet-explorer.hskchain.net — base token
> `0x9B0dC59A3c972a6Cf96823C0f2A0143c470fA79D`, quote token
> `0x4e7E1dE13BF5121dD416067598Cf9A7c81E6076b`, TwinPool A
> `0xb9671EC6424630ECceA9Dc5E9241955cF1836575`, TwinPool B
> `0x08dc25956629326c3324FC5BC26F102253E4B31b`, TwapOracle
> `0xc08FCDc452A1cCa4Ee803511bBCe6FBd9f8FE4Ea` (see `deployments.json`).
> The agent then traded live against mover-driven prices: BUY_BASE on
> pool A, tx `0x8a864bc36dd2b11349002efd5d795337a153616389ea0c22f14bc1b8de552fa3`
> and `0xff050602a38bba4abafe3e25c7ba763aa7444bc18632b8905b2029d065d34912`.
>
> **Status note (1 Dec 2026):** the full pipeline is verified end-to-end —
> deploy, seeded pools, scripted market, autonomous agent, conversational
> CLI — on a local chain running the identical code and chain id 133 (see
> `logs/run-2026-12-01.jsonl`). Verified run: 30 ticks, **3 strategy trades
> + 1 forced stop-loss exit, 4 orders refused by the risk engine** (cooldown),
> final equity 5,992.79 tUSD from a 6,000 bankroll (one small win banked,
> one loser cut at −6.8% by the stop-loss — the cage working as designed).
> Trade txs from that run: buy `0x4635e692…ba0b01f`, buy `0x487763e9…4882850`,
> sell `0xaa4fe83c…609ed97`, stop-loss exit `0xddfcd8e8…28040c`.
> The testnet deploy is one faucet claim away: the faucet's anti-bot gate
> (HMAC-signed API + reCAPTCHA v2 — confirmed by probing
> `faucet-api.hashkeychain.net`, which answers `401 Missing X-Signature
> header` to unsigned calls) requires a human in a browser for ~1 minute to
> fund the agent wallet `0x3Be65CE64A2D1E0145ff2055C9AC1181b6C97521`.
> Afterwards no code changes are needed; only `RPC_URL` changes.

## Project layout

```
contracts/   TestERC20.sol  TwinPool.sol  TwapOracle.sol
src/         agent.js (loop)  signal.js (model)  risk.js (gates)
             config.js (live-tunable config)  cli.js (chat interface)
             deploy.js  mover.js  abis.json (generated)
test/        signal.test.js (9)  risk.test.js (10)
scripts/     compile.js  run-local.sh
logs/        JSONL run logs (every tick, block, trade, exit with tx hash)
demo-script.md   narration + shot list for the demo video
```

## Demo video

See `demo-script.md` — a ~2.5 minute walkthrough: problem, live agent run,
a stop-loss firing, and the conversational CLI retuning risk mid-run.
