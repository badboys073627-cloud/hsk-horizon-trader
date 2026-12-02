'use strict';
/**
 * config.js — user-tunable strategy configuration.
 * The agent re-reads config.json on every tick, so the conversational CLI
 * (or a human with a text editor) can retune the bot live: position size,
 * trade frequency, risk appetite and target assets.
 */
const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, '..', 'config.json');

const DEFAULTS = {
  // strategy
  tickSeconds: 6, // trade frequency: one decision cycle per tick
  tradeSizeQuote: 120, // target order size in quote token (risk engine may cap it)
  enterThreshold: 0.25, // min |score| before the agent acts
  targetPools: ['A', 'B'], // target assets/venues the agent may use
  weights: { momentum: 0.45, deviation: 0.35, spread: 0.20 },
  // risk appetite presets are expanded by applyRiskAppetite()
  riskAppetite: 'balanced', // conservative | balanced | aggressive
  risk: {
    maxTradePct: 0.10,
    maxPositionPct: 0.40,
    stopLossPct: 0.05,
    takeProfitPct: 0.12,
    dailyLossCapPct: 0.08,
    cooldownSeconds: 20,
    maxSlippageBps: 100,
  },
  paused: false,
};

const APPETITES = {
  conservative: { maxTradePct: 0.05, maxPositionPct: 0.25, stopLossPct: 0.03, takeProfitPct: 0.08, dailyLossCapPct: 0.04, cooldownSeconds: 45, maxSlippageBps: 50 },
  balanced: { maxTradePct: 0.10, maxPositionPct: 0.40, stopLossPct: 0.05, takeProfitPct: 0.12, dailyLossCapPct: 0.08, cooldownSeconds: 20, maxSlippageBps: 100 },
  aggressive: { maxTradePct: 0.20, maxPositionPct: 0.65, stopLossPct: 0.08, takeProfitPct: 0.25, dailyLossCapPct: 0.15, cooldownSeconds: 8, maxSlippageBps: 200 },
};

function loadConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return { ...structuredClone(DEFAULTS), ...raw, risk: { ...DEFAULTS.risk, ...(raw.risk || {}) } };
  } catch {
    return structuredClone(DEFAULTS);
  }
}

function saveConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2));
}

function applyRiskAppetite(cfg, appetite) {
  if (!APPETITES[appetite]) throw new Error(`unknown risk appetite: ${appetite}`);
  cfg.riskAppetite = appetite;
  cfg.risk = { ...APPETITES[appetite] };
  return cfg;
}

module.exports = { loadConfig, saveConfig, applyRiskAppetite, DEFAULTS, APPETITES, CONFIG_PATH };
