'use strict';
/**
 * deploy.js — deploys the demo market and funds the agent + mover wallets.
 *
 * Works against ANY EVM RPC: a local chain for rehearsal, or HSK Chain
 * testnet (chain id 133, https://testnet.hsk.xyz) once the deployer wallet
 * holds faucet tHSK. The deployer defaults to the agent key; set
 * DEPLOYER_KEY_FILE to override.
 *
 *   RPC_URL=https://testnet.hsk.xyz node src/deploy.js
 *
 * Writes deployments.json with every address for the agent and the README.
 */
const fs = require('fs');
const path = require('path');
const { ethers } = require('ethers');
const abis = require('./abis.json');
const artifacts = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'artifacts', `${n}.json`), 'utf8'));

const RPC_URL = process.env.RPC_URL || 'http://127.0.0.1:8545';
const keyOf = (name) => fs.readFileSync(path.join(__dirname, '..', '.keys', `${name}.key`), 'utf8').trim();

async function main() {
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const net = await provider.getNetwork();
  const rawWallet = new ethers.Wallet(process.env.DEPLOYER_KEY_FILE ? fs.readFileSync(process.env.DEPLOYER_KEY_FILE, 'utf8').trim() : keyOf('agent'), provider);
  // NonceManager: local nonce tracking — public RPCs (and ganache) can lag on
  // eth_getTransactionCount('pending') right after a tx mines, which would
  // otherwise reuse a nonce on back-to-back sends.
  const deployer = new ethers.NonceManager(rawWallet);
  const deployerAddr = rawWallet.address;
  const agentAddr = new ethers.Wallet(keyOf('agent')).address;
  const moverAddr = new ethers.Wallet(keyOf('mover')).address;
  console.log(`chain ${net.chainId} via ${RPC_URL}`);
  console.log(`deployer/agent ${deployerAddr} balance ${ethers.formatEther(await provider.getBalance(deployerAddr))}`);
  if ((await provider.getBalance(deployerAddr)) === 0n) {
    throw new Error('deployer has no native gas token — fund it first (faucet for testnet, ganache --wallet.account locally)');
  }

  const deploy = async (name, ...args) => {
    const a = artifacts(name);
    const c = await new ethers.ContractFactory(a.abi, a.bytecode, deployer).deploy(...args);
    await c.waitForDeployment();
    console.log(`${name} -> ${await c.getAddress()}`);
    return c;
  };

  const base = await deploy('TestERC20', 'HSK Test Token', 'tHSK');
  const quote = await deploy('TestERC20', 'USD Test Token', 'tUSD');
  const poolA = await deploy('TwinPool', await base.getAddress(), await quote.getAddress());
  const poolB = await deploy('TwinPool', await base.getAddress(), await quote.getAddress());
  const oracle = await deploy('TwapOracle');

  // Supply: mint a demo float to the deployer and spread it around.
  const M = (n) => ethers.parseEther(String(n));
  await (await base.mint(deployerAddr, M(60000))).wait();
  await (await quote.mint(deployerAddr, M(120000))).wait();

  const seed = async (pool, b, q) => {
    await (await base.approve(await pool.getAddress(), b)).wait();
    await (await quote.approve(await pool.getAddress(), q)).wait();
    await (await pool.addLiquidity(b, q)).wait();
    console.log(`seeded pool ${await pool.getAddress()} with ${ethers.formatEther(b)} tHSK / ${ethers.formatEther(q)} tUSD`);
  };
  await seed(poolA, M(10000), M(20000)); // price 2.00
  await seed(poolB, M(10000), M(19000)); // price 1.90 -> standing 5% spread for the agent to find

  // Prime the oracle with a first checkpoint on both pools.
  await (await oracle.update(await poolA.getAddress())).wait();
  await (await oracle.update(await poolB.getAddress())).wait();

  // Fund trading wallets. The agent starts CLEAN (quote only, no base
  // inventory) so its equity/PnL reflects trading, not a passive float.
  // The mover needs both sides so it can push the market in both directions.
  const grants = [
    ['agent', agentAddr, M(0), M(6000)],
    ['mover', moverAddr, M(3000), M(6000)],
  ];
  for (const [label, addr, amtBase, amtQuote] of grants) {
    if (addr !== deployerAddr) {
      if (amtQuote > 0n) await (await quote.transfer(addr, amtQuote)).wait();
      if (amtBase > 0n) await (await base.transfer(addr, amtBase)).wait();
      // A little native gas money for testnet, where wallets are not
      // pre-funded the way local accounts are.
      try { await (await deployer.sendTransaction({ to: addr, value: ethers.parseEther('0.02') })).wait(); } catch { /* local chains pre-fund */ }
    }
    console.log(`${label} wallet ${addr}: ${ethers.formatEther(amtQuote)} tUSD + ${ethers.formatEther(amtBase)} tHSK`);
  }

  const out = {
    chainId: Number(net.chainId),
    rpc: RPC_URL,
    explorer: RPC_URL.includes('testnet.hsk.xyz') ? 'https://testnet-explorer.hskchain.net' : null,
    deployer: deployerAddr,
    agent: agentAddr,
    mover: moverAddr,
    base: await base.getAddress(),
    quote: await quote.getAddress(),
    poolA: await poolA.getAddress(),
    poolB: await poolB.getAddress(),
    oracle: await oracle.getAddress(),
    deployedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(__dirname, '..', 'deployments.json'), JSON.stringify(out, null, 2));
  console.log('deployments.json written');
}

main().catch((e) => { console.error(e); process.exit(1); });
