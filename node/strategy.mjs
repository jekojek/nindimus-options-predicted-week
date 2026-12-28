// Nindimus Options Desk — balanced (route B) long-premium options strategy.
// Pure decision helpers, unit-tested in test.mjs. No network, no secrets.
//
// Route B parameters, chosen by the entrant before the first session:
//   target +1.0%..+1.5% equity per NYSE day, steady rather than explosive;
//   day stop -1.2% (flatten + halt), day profit-lock +2.0% (flatten + halt);
//   total premium at risk <= 32% of equity, per position <= 12%,
//   at most 3 concurrent positions, long premium only (no naked shorts,
//   no stock/crypto hedge fills — options only, per the race gates).

export const PARAMS = {
  dayStopPct: -1.2,
  dayLockPct: 2.0,
  maxPremiumFrac: 0.32,
  perPositionFrac: 0.10,
  maxPositions: 3,
  maxSpreadFrac: 0.05,
  takeProfitPremiumPct: 60,
  stopPremiumPct: -35,
  trendThreshold: 0.0015,
};

export function ema(values, period) {
  if (!values.length) return null;
  const k = 2 / (period + 1);
  let out = values[0];
  for (let i = 1; i < values.length; i++) out = values[i] * k + out * (1 - k);
  return out;
}

// Trend score from 5-minute closes: fast/slow EMA gap plus 1h and day drift.
// Returns {score, direction} where direction is 'call' | 'put' | null.
export function trendSignal(closes) {
  if (!Array.isArray(closes) || closes.length < 30) return { score: 0, direction: null };
  const last = closes[closes.length - 1];
  const fast = ema(closes.slice(-36), 12);
  const slow = ema(closes.slice(-144), 48);
  const emaGap = (fast - slow) / slow;
  const chg1h = closes.length > 12 ? last / closes[closes.length - 13] - 1 : 0;
  const chgDay = closes.length > 78 ? last / closes[closes.length - 79] - 1 : 0;
  const score = emaGap * 2 + chg1h + chgDay * 0.5;
  if (score > PARAMS.trendThreshold) return { score, direction: 'call' };
  if (score < -PARAMS.trendThreshold) return { score, direction: 'put' };
  return { score, direction: null };
}

export function spreadFrac(bid, ask) {
  if (!(bid > 0) || !(ask > 0) || ask < bid) return Infinity;
  return (ask - bid) / ((ask + bid) / 2);
}

export function spreadOk(bid, ask) {
  return spreadFrac(bid, ask) <= PARAMS.maxSpreadFrac;
}

// Daily brake for MPPM(gamma=10): one large down day costs more than one
// large up day earns, so both tails of the day are cut.
export function dayBrake(dayStartEquity, equity) {
  if (!(dayStartEquity > 0) || !(equity > 0)) return { action: 'hold', dayPct: 0 };
  const dayPct = (equity / dayStartEquity - 1) * 100;
  if (dayPct <= PARAMS.dayStopPct) return { action: 'flatten_halt', dayPct, reason: 'day_stop' };
  if (dayPct >= PARAMS.dayLockPct) return { action: 'flatten_halt', dayPct, reason: 'day_lock' };
  return { action: 'hold', dayPct };
}

// Premium budget for a new position, in USD. Zero when any cap binds.
export function premiumBudget(equity, openPremiumUsd, openCount) {
  if (!(equity > 0)) return 0;
  if (openCount >= PARAMS.maxPositions) return 0;
  const room = equity * PARAMS.maxPremiumFrac - Math.max(0, openPremiumUsd);
  return Math.max(0, Math.min(equity * PARAMS.perPositionFrac, room));
}

// Quantity (in contracts/coins) for a premium budget, floored to the venue
// step and capped so one order never opens more than 25% of equity.
export function qtyForPremium(budgetUsd, premiumPerUnit, multiplier, step, equity) {
  if (!(budgetUsd > 0) || !(premiumPerUnit > 0) || !(step > 0)) return 0;
  const capped = Math.min(budgetUsd, equity * 0.24);
  const raw = capped / (premiumPerUnit * multiplier);
  const floored = Math.floor(raw / step + 1e-9) * step;
  return Number(floored.toFixed(6));
}

export function tagFor(commit8, seq) {
  return `mf1.${String(commit8).toLowerCase()}.${seq}`;
}

// Rough Black-Scholes premium estimate for US listed options, where no free
// OPRA quote feed is available. Used only to set a protective limit price
// (estimate x 1.25) and to size contracts; fills happen at the venue ask.
export function bsPremium(spot, strike, years, iv, type) {
  if (!(spot > 0) || !(strike > 0) || !(years > 0) || !(iv > 0)) return 0;
  const d1 = (Math.log(spot / strike) + 0.5 * iv * iv * years) / (iv * Math.sqrt(years));
  const d2 = d1 - iv * Math.sqrt(years);
  const cdf = (x) => 0.5 * (1 + erf(x / Math.SQRT2));
  if (type === 'put') return strike * cdf(-d2) - spot * cdf(-d1);
  return spot * cdf(d1) - strike * cdf(d2);
}

function erf(x) {
  const s = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return s * y;
}

// OCC symbol: SPY + 270108 + C + strike*1000 padded to 8 digits.
export function occSymbol(underlying, expiryIso, type, strike) {
  const [y, m, d] = expiryIso.split('-');
  const yy = y.slice(2);
  const cp = type === 'put' ? 'P' : 'C';
  const strikePart = String(Math.round(strike * 1000)).padStart(8, '0');
  return `${underlying}${yy}${m}${d}${cp}${strikePart}`;
}

export function isOccSymbol(symbol) {
  return /^[A-Z]{1,6}\d{6}[CP]\d{8}$/.test(symbol);
}

export function positionExit(entryPremium, markPremium) {
  if (!(entryPremium > 0) || !(markPremium > 0)) return null;
  const pct = (markPremium / entryPremium - 1) * 100;
  if (pct >= PARAMS.takeProfitPremiumPct) return 'take_profit';
  if (pct <= PARAMS.stopPremiumPct) return 'stop_loss';
  return null;
}
