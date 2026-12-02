'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { RiskEngine } = require('../src/risk');

const clock = (start = 1_700_000_000_000) => {
  let t = start;
  return { now: () => t, advance: (s) => { t += s * 1000; } };
};
const mk = (params, c) => new RiskEngine(params, c.now);

test('approves a normal order inside all limits', () => {
  const c = clock(); const r = mk({}, c);
  r.observeEquity(10000);
  const g = r.checkEntry({ side: 'BUY_BASE', amountQuote: 500, equityQuote: 10000, positionQuote: 0 });
  assert.equal(g.approved, true);
  assert.equal(g.cappedAmount, 500);
});

test('caps an oversized order at maxTradePct of equity', () => {
  const c = clock(); const r = mk({ maxTradePct: 0.1 }, c);
  r.observeEquity(10000);
  const g = r.checkEntry({ side: 'BUY_BASE', amountQuote: 5000, equityQuote: 10000, positionQuote: 0 });
  assert.equal(g.cappedAmount, 1000);
  assert.ok(g.reasons.some((x) => x.includes('max trade')));
});

test('blocks entries that would breach the position cap', () => {
  const c = clock(); const r = mk({ maxPositionPct: 0.4, maxTradePct: 0.5 }, c);
  r.observeEquity(10000);
  const g = r.checkEntry({ side: 'BUY_BASE', amountQuote: 1000, equityQuote: 10000, positionQuote: 3500 });
  assert.equal(g.approved, false);
  assert.ok(g.reasons.some((x) => x.includes('position cap')));
});

test('a risk-reducing SELL is exempt from the position cap', () => {
  const c = clock(); const r = mk({ maxPositionPct: 0.4 }, c);
  r.observeEquity(10000);
  const g = r.checkEntry({ side: 'SELL_BASE', amountQuote: 500, equityQuote: 10000, positionQuote: 4500 });
  assert.equal(g.approved, true);
});

test('kill switch blocks everything until reset', () => {
  const c = clock(); const r = mk({}, c);
  r.observeEquity(10000);
  r.trip('test');
  assert.equal(r.checkEntry({ side: 'BUY_BASE', amountQuote: 10, equityQuote: 10000, positionQuote: 0 }).approved, false);
  r.reset();
  assert.equal(r.checkEntry({ side: 'BUY_BASE', amountQuote: 10, equityQuote: 10000, positionQuote: 0 }).approved, true);
});

test('cooldown blocks rapid-fire entries', () => {
  const c = clock(); const r = mk({ cooldownSeconds: 30 }, c);
  r.observeEquity(10000);
  r.markEntry();
  c.advance(10);
  assert.equal(r.checkEntry({ side: 'BUY_BASE', amountQuote: 10, equityQuote: 10000, positionQuote: 0 }).approved, false);
  c.advance(25);
  assert.equal(r.checkEntry({ side: 'BUY_BASE', amountQuote: 10, equityQuote: 10000, positionQuote: 0 }).approved, true);
});

test('stop-loss fires at the configured drawdown from entry', () => {
  const r = mk({ stopLossPct: 0.05, takeProfitPct: 0.12 }, clock());
  assert.deepEqual(r.evaluatePosition({ entryPrice: 2.0, markPrice: 1.96 }).exit, false);
  const sl = r.evaluatePosition({ entryPrice: 2.0, markPrice: 1.89 });
  assert.equal(sl.exit, true); assert.equal(sl.kind, 'STOP_LOSS');
  const tp = r.evaluatePosition({ entryPrice: 2.0, markPrice: 2.3 });
  assert.equal(tp.exit, true); assert.equal(tp.kind, 'TAKE_PROFIT');
});

test('daily loss cap trips after realised losses breach it', () => {
  const c = clock(); const r = mk({ dailyLossCapPct: 0.08 }, c);
  r.observeEquity(10000);
  r.recordRealised(-500);
  assert.equal(r.dailyLossBreached(0), false);
  r.recordRealised(-400);
  assert.equal(r.dailyLossBreached(0), true);
  const g = r.checkEntry({ side: 'BUY_BASE', amountQuote: 10, equityQuote: 9100, positionQuote: 0 });
  assert.equal(g.approved, false);
});

test('daily counters reset on a new UTC day', () => {
  const c = clock(); const r = mk({ dailyLossCapPct: 0.08 }, c);
  r.observeEquity(10000);
  r.recordRealised(-900);
  assert.equal(r.dailyLossBreached(0), true);
  c.advance(86400 * 2);
  r.observeEquity(9100);
  assert.equal(r.dailyLossBreached(0), false);
});

test('minOut applies the slippage guard', () => {
  const r = mk({ maxSlippageBps: 100 }, clock());
  assert.equal(r.minOut(1000), 990);
  const r2 = mk({ maxSlippageBps: 50 }, clock());
  assert.equal(r2.minOut(1000), 995);
});
