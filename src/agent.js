'use strict';
/**
 * agent.js — the autonomous trading loop.
 *
 * Every tick it:
 *   1. re-reads config.json (live retuning from the CLI),
 *   2. reads both pools + the TWAP oracle,
 *   3. marks equity and the open position to market,
 *   4. forces an exit if the risk engine's stop-loss / take-profit fires,
 *   5. scores the market with the multi-factor model (signal.js),
 *   6. asks the risk engine (risk.js) to approve any entry — it cannot trade
 *      around a refusal,
 *   7. executes the swap on the cheaper/richer pool with an on-chain
 *      slippage guard, and logs everything as JSONL.
 *
 * Usage: RPC_URL=... node src/agent.js [--ticks N]
 */
const fs = require('fs');
const path = require('path');
const { ethers } = require('ethers');
const abis = require('./abis.json');
const { scoreMarket } = require('./signal');
const { RiskEngine } = require('./risk');
const { loadConfig } = require('./config');

const ROOT = path.join(__dirname, '..');
const RPC_URL = process.env.RPC_URL || 'http://127.0.0.1:8545';
const TICKS = (() => { const i = process.argv.indexOf('--ticks'); return i > 0 ? parseInt(process.argv[i + 1], 10) : Infinity; })();

const keyOf = (name) => fs.readFileSync(path.join(ROOT, '.keys', `${name}.key`), 'utf8').trim();
const F = (bi) => Number(ethers.formatEther(bi));
const P = (num) => ethers.parseEther(num.toFixed(18).replace(/\.?0+$/, '') || '0');

function logEvent(ev) {
  const line = JSON.stringify({ t: new Date().toISOString(), ...ev });
  console.log(line);
  fs.appendFileSync(path.join(ROOT, 'logs', `run-${new Date().toISOString().slice(0, 10)}.jsonl`), line + '\n');
}

async function main() {
  const dep = JSON.parse(fs.readFileSync(path.join(ROOT, 'deployments.json'), 'utf8'));
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const wallet = new ethers.Wallet(keyOf('agent'), provider);
  const signer = new ethers.NonceManager(wallet); // local nonce tracking; see deploy.js
  const base = new ethers.Contract(dep.base, abis.TestERC20, signer);
  const quote = new ethers.Contract(dep.quote, abis.TestERC20, signer);
  const pools = {
    A: new ethers.Contract(dep.poolA, abis.TwinPool, signer),
    B: new ethers.Contract(dep.poolB, abis.TwinPool, signer),
  };
  const oracle = new ethers.Contract(dep.oracle, abis.TwapOracle, signer);

  // One-time max approvals so swaps never stall on allowance.
  for (const pool of Object.values(pools)) {
    for (const tok of [base, quote]) {
      const a = await tok.allowance(wallet.address, await pool.getAddress());
      if (a < ethers.parseEther('1000000')) await (await tok.approve(await pool.getAddress(), ethers.MaxUint256)).wait();
    }
  }

  const cfg0 = loadConfig();
  const risk = new RiskEngine(cfg0.risk);
  const historyA = [];
  const historyB = [];
  const historyMid = [];
  let posBase = 0; // strategy position in base token
  let costBasis = 0; // quote spent on the open position
  let realised = 0;
  let trades = 0;
  let startEquity = null;
  const tradeLog = [];

  const readPrice = async (pool) => {
    const [rb, rq] = await Promise.all([pool.reserveBase(), pool.reserveQuote()]);
    return { base: F(rb), quote: F(rq), price: F(rq) / F(rb) };
  };

  for (let tick = 1; tick <= TICKS; tick++) {
    const cfg = loadConfig();
    risk.p = { ...risk.p, ...cfg.risk };
    const control = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'control.json'), 'utf8')); } catch { return {}; } })();
    if (control.kill && !risk.killed) risk.trip('cli kill switch');
    if (!control.kill && risk.killReason === 'cli kill switch') risk.reset();

    const [sA, sB] = await Promise.all([readPrice(pools.A), readPrice(pools.B)]);
    historyA.push(sA.price); historyB.push(sB.price); historyMid.push((sA.price + sB.price) / 2);
    if (historyA.length > 40) { historyA.shift(); historyB.shift(); historyMid.shift(); }

    // Keep the oracle warm; tolerate failure (spot fallback still works).
    try { await (await oracle.update(dep.poolA)).wait(); } catch { /* noop */ }
    let twapA = sA.price;
    try { twapA = F(await oracle.twap(dep.poolA, 300)); if (!twapA) twapA = sA.price; } catch { /* spot fallback */ }

    const mid = (sA.price + sB.price) / 2;
    const [balQ, balB] = await Promise.all([quote.balanceOf(wallet.address), base.balanceOf(wallet.address)]);
    const equity = F(balQ) + F(balB) * mid;
    if (startEquity === null) startEquity = equity;
    risk.observeEquity(equity);
    const avgEntry = posBase > 0 ? costBasis / posBase : 0;
    const unrealised = posBase > 0 ? posBase * mid - costBasis : 0;

    const state = {
      updatedAt: new Date().toISOString(), tick,
      prices: { A: sA.price, B: sB.price, mid, twapA },
      equity, startEquity, pnl: equity - startEquity, realised, unrealised,
      position: { base: posBase, avgEntry, valueQuote: posBase * mid },
      balances: { quote: F(balQ), base: F(balB) },
      trades, killed: risk.killed, config: cfg,
    };
    fs.writeFileSync(path.join(ROOT, 'state.json'), JSON.stringify(state, null, 2));

    // 1) Forced exits first — risk engine owns these.
    if (posBase > 0) {
      const verdict = risk.evaluatePosition({ entryPrice: avgEntry, markPrice: mid });
      if (verdict.exit) {
        const pool = sB.price > sA.price ? pools.B : pools.A; // sell into the richer pool
        const amountIn = P(posBase);
        const quoted = F(await pool.quoteOut(dep.base, amountIn));
        const minOut = P(risk.minOut(quoted));
        const tx = await pool.swap(dep.base, amountIn, minOut);
        const rc = await tx.wait();
        const got = quoted; // close enough for the demo ledger; event carries exact out
        const pnl = got - costBasis;
        realised += pnl; risk.recordRealised(pnl);
        logEvent({ type: 'exit', kind: verdict.kind, pnlPct: verdict.pnlPct, pnlQuote: pnl, tx: rc.hash, pool: sB.price > sA.price ? 'B' : 'A' });
        tradeLog.push({ kind: verdict.kind, tx: rc.hash });
        posBase = 0; costBasis = 0; trades++;
        await new Promise((r) => setTimeout(r, cfg.tickSeconds * 1000));
        continue;
      }
    }

    // 2) Score + gate + execute.
    const sig = scoreMarket({
      pricesA: historyA, pricesB: historyB, pricesMid: historyMid, twapA,
      weights: cfg.weights, enterThreshold: cfg.enterThreshold,
    });
    logEvent({ type: 'tick', tick, priceA: sA.price, priceB: sB.price, twapA, equity, posBase, signal: sig.rationale });

    const wantTrade = sig.action !== 'HOLD' && !cfg.paused && cfg.targetPools.includes(sig.pool);
    if (wantTrade) {
      const pool = pools[sig.pool];
      const spot = sig.pool === 'A' ? sA.price : sB.price;
      if (sig.action === 'BUY_BASE') {
        const gate = risk.checkEntry({ side: 'BUY_BASE', amountQuote: cfg.tradeSizeQuote, equityQuote: equity, positionQuote: posBase * mid, unrealised });
        if (!gate.approved) {
          logEvent({ type: 'blocked', action: sig.action, reasons: gate.reasons });
        } else {
          const amountIn = P(gate.cappedAmount);
          const quoted = F(await pool.quoteOut(dep.quote, amountIn));
          const tx = await pool.swap(dep.quote, amountIn, P(risk.minOut(quoted)));
          const rc = await tx.wait();
          posBase += quoted; costBasis += gate.cappedAmount;
          risk.markEntry(); trades++;
          logEvent({ type: 'trade', action: 'BUY_BASE', pool: sig.pool, spentQuote: gate.cappedAmount, gotBase: quoted, price: spot, tx: rc.hash });
          tradeLog.push({ kind: 'BUY_BASE', tx: rc.hash });
        }
      } else if (sig.action === 'SELL_BASE' && posBase > 0) {
        const baseToSell = Math.min(posBase, cfg.tradeSizeQuote / spot);
        const gate = risk.checkEntry({ side: 'SELL_BASE', amountQuote: baseToSell * spot, equityQuote: equity, positionQuote: posBase * mid, unrealised });
        if (!gate.approved) {
          logEvent({ type: 'blocked', action: sig.action, reasons: gate.reasons });
        } else {
          const amountIn = P(baseToSell);
          const quoted = F(await pool.quoteOut(dep.base, amountIn));
          const tx = await pool.swap(dep.base, amountIn, P(risk.minOut(quoted)));
          const rc = await tx.wait();
          const pnl = quoted - avgEntry * baseToSell;
          realised += pnl; risk.recordRealised(pnl);
          posBase -= baseToSell; costBasis -= avgEntry * baseToSell;
          if (posBase < 1e-9) { posBase = 0; costBasis = 0; }
          risk.markEntry(); trades++;
          logEvent({ type: 'trade', action: 'SELL_BASE', pool: sig.pool, soldBase: baseToSell, gotQuote: quoted, pnlQuote: pnl, price: spot, tx: rc.hash });
          tradeLog.push({ kind: 'SELL_BASE', tx: rc.hash });
        }
      }
    }

    if (tick < TICKS) await new Promise((r) => setTimeout(r, cfg.tickSeconds * 1000));
  }

  logEvent({ type: 'done', trades, realised, finalEquity: startEquity === null ? null : undefined });
  console.log(`AGENT_DONE trades=${trades} realised=${realised.toFixed(4)}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
