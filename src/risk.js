'use strict';
/**
 * risk.js — the risk engine. It is deliberately a separate module with no
 * chain access: the agent must ask it before every trade, and it can only
 * say no. Rules enforced here (mirrored in plain language in the README):
 *
 *  - kill switch        : when tripped, nothing trades, entries or exits via
 *                         the strategy loop (an explicit manual exit still can)
 *  - max trade size     : one order may not exceed `maxTradePct` of equity
 *  - max position size  : the resulting position may not exceed
 *                         `maxPositionPct` of equity
 *  - stop-loss          : a position marked `stopLossPct` below its average
 *                         entry must be exited
 *  - take-profit        : optional symmetric exit above entry
 *  - daily loss cap     : once realised + unrealised PnL for the UTC day is
 *                         worse than -`dailyLossCapPct` of day-start equity,
 *                         entries stop for the rest of the day
 *  - cooldown           : minimum seconds between entries
 *  - slippage guard     : every order carries minOut = quote * (1 - bps)
 */

const DEFAULT_RISK = {
  maxTradePct: 0.10, // of equity, per order
  maxPositionPct: 0.40, // of equity, total position value
  stopLossPct: 0.05,
  takeProfitPct: 0.12,
  dailyLossCapPct: 0.08,
  cooldownSeconds: 20,
  maxSlippageBps: 100, // 1%
};

class RiskEngine {
  constructor(params = {}, nowFn = () => Date.now()) {
    this.p = { ...DEFAULT_RISK, ...params };
    this.now = nowFn;
    this.killed = false;
    this.lastEntryAt = 0;
    this.dayKey = this._dayKey(this.now());
    this.dayStartEquity = null;
    this.realisedToday = 0;
  }

  _dayKey(t) { return new Date(t).toISOString().slice(0, 10); }

  /** Call once per tick with the current equity so the daily cap can arm. */
  observeEquity(equity) {
    const key = this._dayKey(this.now());
    if (key !== this.dayKey) {
      this.dayKey = key;
      this.dayStartEquity = equity;
      this.realisedToday = 0;
    }
    if (this.dayStartEquity === null) this.dayStartEquity = equity;
  }

  recordRealised(pnl) { this.realisedToday += pnl; }

  trip(reason) { this.killed = true; this.killReason = reason || 'manual'; }
  reset() { this.killed = false; this.killReason = null; }

  /** Daily PnL as a fraction of day-start equity (negative = losing). */
  dailyPnlFraction(unrealised = 0) {
    if (!this.dayStartEquity) return 0;
    return (this.realisedToday + unrealised) / this.dayStartEquity;
  }

  dailyLossBreached(unrealised = 0) {
    return this.dailyPnlFraction(unrealised) <= -this.p.dailyLossCapPct;
  }

  /**
   * Gate an entry order.
   * @param {object} o
   * @param {'BUY_BASE'|'SELL_BASE'} o.side
   * @param {number} o.amountQuote  order value denominated in quote token
   * @param {number} o.equityQuote  total account equity in quote
   * @param {number} o.positionQuote current position value in quote (signed by side held)
   * @param {number} [o.unrealised] unrealised PnL in quote
   * @returns {{approved:boolean, reasons:string[], cappedAmount:number}}
   */
  checkEntry(o) {
    const reasons = [];
    if (this.killed) reasons.push(`kill switch active (${this.killReason || 'manual'})`);
    if (!(o.equityQuote > 0)) reasons.push('equity unknown or zero');

    const sinceLast = (this.now() - this.lastEntryAt) / 1000;
    if (this.lastEntryAt && sinceLast < this.p.cooldownSeconds) {
      reasons.push(`cooldown: ${sinceLast.toFixed(0)}s < ${this.p.cooldownSeconds}s`);
    }
    if (this.dailyLossBreached(o.unrealised || 0)) {
      reasons.push(`daily loss cap breached (${(this.dailyPnlFraction(o.unrealised || 0) * 100).toFixed(2)}%)`);
    }

    const maxTrade = this.p.maxTradePct * (o.equityQuote || 0);
    const cappedAmount = Math.min(o.amountQuote, maxTrade);
    if (o.amountQuote > maxTrade) {
      reasons.push(`order ${o.amountQuote.toFixed(2)} exceeds max trade ${maxTrade.toFixed(2)} (capped)`);
    }
    // Entries that grow the position must respect the position cap. A SELL
    // that reduces an existing long is risk-reducing and exempt.
    const growsPosition = o.side === 'BUY_BASE';
    if (growsPosition) {
      const resulting = (o.positionQuote || 0) + cappedAmount;
      if (resulting > this.p.maxPositionPct * (o.equityQuote || 0)) {
        reasons.push(`position cap: resulting ${resulting.toFixed(2)} > ${(this.p.maxPositionPct * o.equityQuote).toFixed(2)}`);
      }
    }
    const hardBlock = reasons.some((r) =>
      r.startsWith('kill switch') || r.startsWith('cooldown') || r.startsWith('daily loss') ||
      r.startsWith('position cap') || r.startsWith('equity'));
    return { approved: !hardBlock && cappedAmount > 0, reasons, cappedAmount };
  }

  markEntry() { this.lastEntryAt = this.now(); }

  /**
   * Decide whether an open position must be exited.
   * @returns {{exit:boolean, kind:null|'STOP_LOSS'|'TAKE_PROFIT', pnlPct:number}}
   */
  evaluatePosition({ entryPrice, markPrice }) {
    if (!entryPrice || entryPrice <= 0 || !markPrice) return { exit: false, kind: null, pnlPct: 0 };
    const pnlPct = markPrice / entryPrice - 1;
    if (pnlPct <= -this.p.stopLossPct) return { exit: true, kind: 'STOP_LOSS', pnlPct };
    if (pnlPct >= this.p.takeProfitPct) return { exit: true, kind: 'TAKE_PROFIT', pnlPct };
    return { exit: false, kind: null, pnlPct };
  }

  /** Slippage guard: minimum acceptable output for a quoted amount. */
  minOut(quotedOut) {
    return quotedOut * (1 - this.p.maxSlippageBps / 10000);
  }
}

module.exports = { RiskEngine, DEFAULT_RISK };
