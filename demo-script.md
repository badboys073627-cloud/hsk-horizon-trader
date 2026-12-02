# Demo video script — HSK Horizon Trader (~2.5 min)

Goal: a judge with no context should understand the problem, see the agent
trade autonomously on-chain, see the risk cage fire, and see a human steer
it conversationally — in that order.

## Shot list

1. **Hook (0:00–0:20)** — Title card + one line: "Small DEX pools dislocate
   between venues and nobody watches them at 3 a.m. This agent does — and it
   physically cannot break its own risk rules." Show the two pool prices
   already drifting apart on the explorer.
2. **The market (0:20–0:45)** — Terminal: `bash scripts/run-local.sh` (or the
   testnet commands). Point at the deployed contracts on the explorer:
   two TwinPool venues, one TWAP oracle. "We deployed our own two-venue
   market because there is no public testnet DEX — the agent itself only
   speaks standard AMM calls."
3. **The brain (0:45–1:15)** — Agent log scrolling. Freeze on one tick line:
   walk the factor breakdown (momentum / deviation / spread / volatility
   damper) → score → BUY routed to the cheaper pool. Show the tx on the
   explorer.
4. **The cage (1:15–1:50)** — Mover dumps; price falls through the stop-loss;
   the agent force-exits and the log shows `exit STOP_LOSS` with the tx.
   Then show a `blocked` line: an order the risk engine refused (cooldown /
   position cap). "The model proposes; the risk engine disposes."
5. **The conversation (1:50–2:20)** — CLI: `positions`, `pnl`,
   `set risk aggressive`, `set size 300` — agent behaviour changes next tick
   with no restart. Finish with `kill` and show trading halt instantly.
6. **Close (2:20–2:30)** — Recap card: 19 unit tests, every trade gated,
   code + run logs public. "Built for HSK Chain Horizon, Track 1."

## Narration notes

- Keep the honesty line in: "The AI is a statistical model, not an LLM —
  every factor is inspectable in the log."
- If the testnet deploy has landed by recording time, shoot against the
  testnet explorer; otherwise the local chain footage is identical code and
  the README status note explains the faucet gate.
