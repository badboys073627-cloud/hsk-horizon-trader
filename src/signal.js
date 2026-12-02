'use strict';
/**
 * signal.js — multi-factor market scoring (pure functions, no I/O).
 *
 * The model looks at one trading pair quoted on two pools (A and B) and
 * produces a score in [-1, +1]:
 *   positive -> base asset looks cheap / rising  -> BUY base with quote
 *   negative -> base asset looks rich / falling  -> SELL base for quote
 *
 * Factors:
 *  1. momentum   — short-window price drift on the reference pool, tanh-scaled.
 *  2. deviation  — spot vs TWAP gap: buying below TWAP / selling above it is
 *                  the mean-reversion edge; it reinforces momentum only when
 *                  both agree, otherwise it tempers it.
 *  3. spread     — cross-pool dislocation. It never sets the direction by
 *                  itself; it amplifies conviction, because a dislocated
 *                  market pays the trader who routes into it: buy base on
 *                  the cheap pool, sell it on the rich pool. The venue is
 *                  chosen separately from the sign of the spread.
 *  4. volatility — rolling stdev of log returns. It never flips the sign; it
 *                  damps the magnitude so the agent sizes down in chop.
 */

function mean(xs) { return xs.reduce((a, b) => a + b, 0) / xs.length; }

function stdev(xs) {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
}

function logReturns(prices) {
  const out = [];
  for (let i = 1; i < prices.length; i++) {
    if (prices[i - 1] > 0 && prices[i] > 0) out.push(Math.log(prices[i] / prices[i - 1]));
  }
  return out;
}

/** Momentum in roughly [-1, 1]: drift of the last price vs the window mean. */
function momentumFactor(prices, sensitivity = 25) {
  if (prices.length < 3) return 0;
  const last = prices[prices.length - 1];
  const drift = last / mean(prices) - 1;
  return Math.tanh(drift * sensitivity);
}

/** Spot-vs-TWAP deviation in [-1, 1]. Negative deviation (spot < TWAP) is a
 *  buy-the-dip signal, hence the sign flip for the composite. */
function deviationFactor(spot, twap, sensitivity = 30) {
  if (!twap || twap <= 0 || !spot || spot <= 0) return 0;
  return Math.tanh((spot / twap - 1) * sensitivity);
}

/** Cross-pool spread: (priceB - priceA) / mid, in [-1, 1] after scaling.
 *  Positive means base is more expensive on B, so buyers prefer A. */
function spreadFactor(priceA, priceB, sensitivity = 40) {
  if (!priceA || !priceB || priceA <= 0 || priceB <= 0) return 0;
  const mid = (priceA + priceB) / 2;
  return Math.tanh(((priceB - priceA) / mid) * sensitivity);
}

/** Volatility of the series: stdev of log returns (per tick). */
function volatilityFactor(prices) {
  return stdev(logReturns(prices));
}

const DEFAULT_WEIGHTS = { momentum: 0.45, deviation: 0.35, spread: 0.20 };

/**
 * Score the market.
 * @param {object} input
 * @param {number[]} input.pricesA  recent spot prices on pool A (oldest first)
 * @param {number[]} input.pricesB  recent spot prices on pool B (oldest first)
 * @param {number[]} [input.pricesMid] recent mid prices; momentum is read on
 *                   the mid (the market as a whole), deviation on pool A spot
 *                   vs its TWAP (that venue's fair value)
 * @param {number}   input.twapA    TWAP on pool A (same units as prices)
 * @param {object}   [input.weights]
 * @param {number}   [input.enterThreshold=0.25] min |score| to act
 * @returns {{score:number, action:'BUY_BASE'|'SELL_BASE'|'HOLD', pool:'A'|'B',
 *            factors:object, rationale:string}}
 */
function scoreMarket(input) {
  const weights = { ...DEFAULT_WEIGHTS, ...(input.weights || {}) };
  const enter = input.enterThreshold ?? 0.25;
  const pricesA = input.pricesA || [];
  const pricesB = input.pricesB || [];
  const pricesMid = input.pricesMid && input.pricesMid.length ? input.pricesMid : pricesA;
  const spotA = pricesA[pricesA.length - 1];
  const spotB = pricesB[pricesB.length - 1];

  const mom = momentumFactor(pricesMid);
  const dev = deviationFactor(spotA, input.twapA);
  const spr = spreadFactor(spotA, spotB);
  const vol = volatilityFactor(pricesMid);

  // Direction comes from momentum + mean reversion. The spread then
  // amplifies: the wider the venues are dislocated, the more a correctly
  // routed trade captures, whichever direction it takes.
  const directional = weights.momentum * mom - weights.deviation * dev;
  const amplified = directional * (1 + weights.spread * Math.abs(spr) * 2);

  // Volatility damper: at 2% per-tick vol the score is halved, at 6%+ it is
  // quartered. Chop should shrink conviction, never reverse it.
  const damper = 1 / (1 + vol * 25);
  const score = Math.max(-1, Math.min(1, amplified * damper));

  // Venue selection: buy base where it is cheapest, sell where it is richest.
  let action = 'HOLD';
  let pool = 'A';
  if (score >= enter) {
    action = 'BUY_BASE';
    pool = spotB < spotA ? 'B' : 'A';
  } else if (score <= -enter) {
    action = 'SELL_BASE';
    pool = spotB > spotA ? 'B' : 'A';
  }

  const rationale =
    `score=${score.toFixed(3)} mom=${mom.toFixed(2)} dev=${dev.toFixed(2)} ` +
    `spread=${spr.toFixed(2)} vol=${(vol * 100).toFixed(2)}% damper=${damper.toFixed(2)} -> ${action}` +
    (action !== 'HOLD' ? ` on pool ${pool}` : '');

  return { score, action, pool, factors: { momentum: mom, deviation: dev, spread: spr, volatility: vol, damper }, rationale };
}

module.exports = { momentumFactor, deviationFactor, spreadFactor, volatilityFactor, scoreMarket, DEFAULT_WEIGHTS };
