'use strict';
/**
 * cli.js — the conversational interface the track brief asks for.
 *
 * Talk to the running agent in plain commands:
 *   status              prices, equity, kill-switch state
 *   positions           open position + average entry + unrealised PnL
 *   pnl                 realised / unrealised / total PnL
 *   trades              recent trades from the run log
 *   config              show the live strategy configuration
 *   set size 250        target order size (quote token)
 *   set freq 10         seconds between decision ticks
 *   set risk aggressive risk appetite: conservative | balanced | aggressive
 *   set assets A        restrict venues, e.g. "A" or "A,B"
 *   pause / resume      stop / restart entries (exits still run)
 *   kill / reset        trip / clear the kill switch
 *   help, quit
 *
 * The agent re-reads config.json + control.json every tick, so changes land
 * within one tick — no restart.
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { loadConfig, saveConfig, applyRiskAppetite } = require('./config');

const ROOT = path.join(__dirname, '..');
const readState = () => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'state.json'), 'utf8')); } catch { return null; } };
const readControl = () => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'control.json'), 'utf8')); } catch { return {}; } };
const writeControl = (c) => fs.writeFileSync(path.join(ROOT, 'control.json'), JSON.stringify(c, null, 2));
const money = (n) => (n === undefined || n === null ? '—' : `${n >= 0 ? '' : ''}${Number(n).toFixed(2)}`);

function recentTrades(n = 8) {
  const file = path.join(ROOT, 'logs', `run-${new Date().toISOString().slice(0, 10)}.jsonl`);
  try {
    return fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
      .filter((e) => e.type === 'trade' || e.type === 'exit').slice(-n);
  } catch { return []; }
}

function handle(line) {
  const [cmd, ...rest] = line.trim().split(/\s+/);
  const s = readState();
  switch ((cmd || '').toLowerCase()) {
    case 'status': {
      if (!s) return 'agent has not written state yet — is it running?';
      return `tick ${s.tick} | price A ${s.prices.A.toFixed(4)} B ${s.prices.B.toFixed(4)} TWAP ${s.prices.twapA.toFixed(4)} | equity ${money(s.equity)} tUSD | PnL ${money(s.pnl)} | trades ${s.trades} | killed=${s.killed}`;
    }
    case 'positions': {
      if (!s) return 'no state yet';
      const p = s.position;
      return p.base > 0
        ? `LONG ${p.base.toFixed(4)} tHSK @ avg ${p.avgEntry.toFixed(4)} | value ${money(p.valueQuote)} tUSD | unrealised ${money(s.unrealised)}`
        : 'flat — no open position';
    }
    case 'pnl': {
      if (!s) return 'no state yet';
      return `realised ${money(s.realised)} | unrealised ${money(s.unrealised)} | total ${money(s.pnl)} tUSD (start equity ${money(s.startEquity)})`;
    }
    case 'trades': {
      const t = recentTrades();
      if (!t.length) return 'no trades yet today';
      return t.map((e) => `${e.t} ${e.type === 'exit' ? e.kind : e.action} pool ${e.pool || ''} tx ${e.tx}`).join('\n');
    }
    case 'config': {
      const c = loadConfig();
      return `size=${c.tradeSizeQuote} freq=${c.tickSeconds}s appetite=${c.riskAppetite} assets=${c.targetPools.join(',')} paused=${c.paused} threshold=${c.enterThreshold}\nrisk=${JSON.stringify(c.risk)}`;
    }
    case 'set': {
      const [what, val] = rest;
      const c = loadConfig();
      if (what === 'size') { c.tradeSizeQuote = Number(val); saveConfig(c); return `order size -> ${c.tradeSizeQuote} tUSD`; }
      if (what === 'freq') { c.tickSeconds = Number(val); saveConfig(c); return `tick frequency -> ${c.tickSeconds}s`; }
      if (what === 'risk') { applyRiskAppetite(c, val); saveConfig(c); return `risk appetite -> ${val} (${JSON.stringify(c.risk)})`; }
      if (what === 'assets') { c.targetPools = val.split(',').map((x) => x.trim().toUpperCase()); saveConfig(c); return `target pools -> ${c.targetPools.join(',')}`; }
      if (what === 'threshold') { c.enterThreshold = Number(val); saveConfig(c); return `enter threshold -> ${c.enterThreshold}`; }
      return 'set what? size | freq | risk | assets | threshold';
    }
    case 'pause': { const c = loadConfig(); c.paused = true; saveConfig(c); return 'entries paused (stop-loss exits still run)'; }
    case 'resume': { const c = loadConfig(); c.paused = false; saveConfig(c); return 'entries resumed'; }
    case 'kill': { writeControl({ ...readControl(), kill: true }); return 'KILL SWITCH TRIPPED — agent will not trade'; }
    case 'reset': { writeControl({ ...readControl(), kill: false }); return 'kill switch cleared'; }
    case 'help': return 'commands: status | positions | pnl | trades | config | set size/freq/risk/assets/threshold | pause | resume | kill | reset | quit';
    case 'quit': case 'exit': process.exit(0); return '';
    case '': return '';
    default: return `unknown command "${cmd}" — try "help"`;
  }
}

console.log('HSK Horizon Trader — conversational CLI. Type "help".');
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'trader> ' });
rl.prompt();
rl.on('line', (line) => { const out = handle(line); if (out) console.log(out); rl.prompt(); });
