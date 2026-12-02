'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { momentumFactor, deviationFactor, spreadFactor, volatilityFactor, scoreMarket } = require('../src/signal');

test('momentum is positive in a rising market, negative in a falling one', () => {
  const up = [100, 101, 102, 103, 104, 105];
  const down = [105, 104, 103, 102, 101, 100];
  assert.ok(momentumFactor(up) > 0.2, `up=${momentumFactor(up)}`);
  assert.ok(momentumFactor(down) < -0.2, `down=${momentumFactor(down)}`);
});

test('momentum needs at least 3 points', () => {
  assert.equal(momentumFactor([1, 2]), 0);
  assert.equal(momentumFactor([]), 0);
});

test('deviation: spot below TWAP reads negative (dip), above reads positive', () => {
  assert.ok(deviationFactor(95, 100) < 0);
  assert.ok(deviationFactor(105, 100) > 0);
  assert.equal(deviationFactor(100, 0), 0);
});

test('spread factor: positive when pool B is richer than pool A', () => {
  assert.ok(spreadFactor(2.0, 2.2) > 0);
  assert.ok(spreadFactor(2.2, 2.0) < 0);
  assert.equal(spreadFactor(2.0, 2.0), 0);
});

test('volatility is zero for a flat series and grows with chop', () => {
  assert.equal(volatilityFactor([2, 2, 2, 2]), 0);
  const calm = volatilityFactor([100, 100.5, 101, 101.5]);
  const wild = volatilityFactor([100, 110, 95, 115, 90]);
  assert.ok(wild > calm * 3, `wild=${wild} calm=${calm}`);
});

test('scoreMarket buys a rising, below-TWAP market and routes to the cheap pool', () => {
  const pricesA = [2.0, 2.02, 2.04, 2.06, 2.08, 2.1];
  const pricesB = pricesA.map((p) => p * 0.97); // B is cheaper
  const out = scoreMarket({ pricesA, pricesB, twapA: 2.16, enterThreshold: 0.2 });
  assert.equal(out.action, 'BUY_BASE');
  assert.equal(out.pool, 'B');
  assert.ok(out.score > 0.2);
});

test('scoreMarket holds in a flat market', () => {
  const flat = [2, 2, 2, 2, 2, 2];
  const out = scoreMarket({ pricesA: flat, pricesB: flat, twapA: 2 });
  assert.equal(out.action, 'HOLD');
  assert.ok(Math.abs(out.score) < 0.05);
});

test('scoreMarket sells a falling market into the richer pool', () => {
  const pricesA = [2.2, 2.16, 2.12, 2.08, 2.04, 2.0];
  const pricesB = pricesA.map((p) => p * 1.03); // B richer
  const out = scoreMarket({ pricesA, pricesB, twapA: 1.96, enterThreshold: 0.2 });
  assert.equal(out.action, 'SELL_BASE');
  assert.equal(out.pool, 'B');
});

test('high volatility damps the score toward HOLD', () => {
  const wild = [2.0, 2.3, 1.8, 2.25, 1.85, 2.2];
  const calm = [2.0, 2.03, 2.06, 2.09, 2.12, 2.15];
  const wildOut = scoreMarket({ pricesA: wild, pricesB: wild, twapA: 2.1, enterThreshold: 0.05 });
  const calmOut = scoreMarket({ pricesA: calm, pricesB: calm, twapA: 2.1, enterThreshold: 0.05 });
  assert.ok(wildOut.factors.damper < calmOut.factors.damper);
});
