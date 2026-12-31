// Nindimus Options Desk — v3 all-out recovery long-premium strategy.
// Pure decision helpers, unit-tested in test.mjs. No network, no secrets.
//
// Iteration ledger:
//   v1 (route B, balanced, commit 6db1bb3b): target +1.0%..+1.5%/day,
//     day stop -1.2%, lock +2.0%, premium <=32% total / 10% per position,
//     spread <=5%, exits +60%/-35%, trend threshold 0.0015.
//     Live result after two NYSE days: rank 1036/1135, MPPM -3.43,
//     paper equity $97,293 (-2.71%), day-stop hit both days. Diagnosis:
//     spread/surcharge cost about -0.43% of equity on entry, weak trend
//     scores (0.007-0.011) did not carry premium + theta, and the +2%
//     day lock capped the upside below what MPPM(gamma=10) recovery
//     needs: even three +2% days left MPPM near +1.3, under the rank-25
//     line (MPPM 2.31 / +0.94% on Dec 29 2026 14:10 WIB). Recovery
//     needs roughly +4% per remaining day.
//   v3 (this file, approved Dec 31 2026 evening, two sessions left):
//     splits so far -1.34%, -1.39%, +5.00% (MPPM 0.83), and Dec 31
//     already -2.18% intraday with the v2 day-stop halt latched, so v2
//     cannot trade the Dec 31 NYSE session at all. Closing Dec 31 at
//     -2.18% leaves final MPPM near 1.26 even on a +5% Jan 4; recovering
//     Dec 31 to +2.7% with +2.7% on Jan 4 reaches MPPM 3, and +5.2%
//     both days reaches MPPM 5. v3 therefore widens the day stop to
//     -4.0% (accepting a worse down day as the price of a recovery
//     chance), raises the day lock to +8.0%, premium caps to 75% total
//     / 24% per position, exits +150%/-50%; spread gate and trend
//     threshold unchanged. A latched halt now clears when the brake no
//     longer triggers, so a parameter change can re-arm the same day.
//   v2 (approved Dec 29 2026): target +3%..+5% equity per
//     NYSE day; day stop -1.8% (flatten + halt), day profit-lock +5.0%;
//     total premium at risk <= 50% of equity, per position <= 22%,
//     at most 3 concurrent positions, long premium only (no naked
//     shorts, no stock/crypto hedge fills — options only, race gates);
//     spread <= 3% of mid; exits +100%/-40% premium; trend threshold
//     0.006 to filter the weak signals that lost in v1 (untested live,
//     a hypothesis, not a proven improvement).

export const PARAMS = {
  dayStopPct: -4.0,
  dayLockPct: 8.0,
  maxPremiumFrac: 0.75,
  perPositionFrac: 0.24,
  maxPositions: 3,
  maxSpreadFrac: 0.03,
  takeProfitPremiumPct: 150,
  stopPremiumPct: -50,
  trendThreshold: 0.006,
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

// A halt latched earlier today clears once the brake no longer triggers
// (equity recovered, or parameters widened by a new version). While flat
// after a halt, equity does not move on its own, so this cannot oscillate.
export function shouldClearHalt(haltedDay, today, brake) {
  return haltedDay === today && brake?.action === 'hold';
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
