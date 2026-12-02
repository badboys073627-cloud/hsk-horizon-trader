'use strict';
/**
 * mover.js — a scripted "market" wallet. A fresh two-pool testnet has no
 * other traders, so this wallet plays the rest of the market: it pushes
 * pool B around in waves (pump, drift, dump) and occasionally leans on
 * pool A, which is exactly what creates the momentum and cross-pool spread
 * the agent is built to detect. Deterministic-ish pattern, random sizes.
 *
 * Usage: RPC_URL=... node src/mover.js [--swaps N] [--interval S]
 */
const fs = require('fs');
const path = require('path');
const { ethers } = require('ethers');
const abis = require('./abis.json');

const ROOT = path.join(__dirname, '..');
const RPC_URL = process.env.RPC_URL || 'http://127.0.0.1:8545';
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? Number(process.argv[i + 1]) : d; };
const SWAPS = arg('--swaps', 14);
const INTERVAL = arg('--interval', 7);
const keyOf = (name) => fs.readFileSync(path.join(ROOT, '.keys', `${name}.key`), 'utf8').trim();
const F = (bi) => Number(ethers.formatEther(bi));
const P = (num) => ethers.parseEther(num.toFixed(18).replace(/\.?0+$/, '') || '0');

async function main() {
  const dep = JSON.parse(fs.readFileSync(path.join(ROOT, 'deployments.json'), 'utf8'));
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const wallet = new ethers.Wallet(keyOf('mover'), provider);
  const signer = new ethers.NonceManager(wallet); // local nonce tracking; see deploy.js
  const base = new ethers.Contract(dep.base, abis.TestERC20, signer);
  const quote = new ethers.Contract(dep.quote, abis.TestERC20, signer);
  const pools = { A: new ethers.Contract(dep.poolA, abis.TwinPool, signer), B: new ethers.Contract(dep.poolB, abis.TwinPool, signer) };
  for (const pool of Object.values(pools)) {
    for (const tok of [base, quote]) {
      if ((await tok.allowance(wallet.address, await pool.getAddress())) < ethers.parseEther('1000000')) {
        await (await tok.approve(await pool.getAddress(), ethers.MaxUint256)).wait();
      }
    }
  }

  // Wave pattern: three buys (pump), one sell, two buys, three sells (dump),
  // then drift. Pool B is the stage; pool A gets an occasional nudge.
  const pattern = ['BUY', 'BUY', 'BUY', 'SELL', 'BUY', 'BUY', 'SELL', 'SELL', 'SELL', 'BUY', 'SELL', 'BUY', 'BUY', 'SELL'];
  for (let i = 0; i < SWAPS; i++) {
    const dir = pattern[i % pattern.length];
    const poolName = i % 3 === 2 ? 'A' : 'B';
    const pool = pools[poolName];
    const size = 500 + Math.random() * 600; // quote value of the move
    try {
      if (dir === 'BUY') {
        const tx = await pool.swap(dep.quote, P(size), 0);
        const rc = await tx.wait();
        console.log(`mover ${i + 1}/${SWAPS} BUY pool ${poolName} ${size.toFixed(0)} tUSD tx=${rc.hash}`);
      } else {
        const [rb, rq] = await Promise.all([pool.reserveBase(), pool.reserveQuote()]);
        const price = F(rq) / F(rb);
        const baseAmt = size / price;
        const bal = F(await base.balanceOf(wallet.address));
        const amt = Math.min(baseAmt, bal * 0.5);
        if (amt <= 0) { console.log('mover: no base to sell, skipping'); }
        else {
          const tx = await pool.swap(dep.base, P(amt), 0);
          const rc = await tx.wait();
          console.log(`mover ${i + 1}/${SWAPS} SELL pool ${poolName} ${amt.toFixed(1)} tHSK tx=${rc.hash}`);
        }
      }
    } catch (e) { console.log(`mover swap ${i + 1} failed: ${e.shortMessage || e.message}`); }
    if (i < SWAPS - 1) await new Promise((r) => setTimeout(r, INTERVAL * 1000));
  }
  console.log('MOVER_DONE');
}

main().catch((e) => { console.error(e); process.exit(1); });
