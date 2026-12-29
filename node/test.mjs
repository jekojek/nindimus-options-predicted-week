// Unit tests for strategy helpers. Run: node test.mjs
import assert from 'node:assert';
import { trendSignal, spreadOk, dayBrake, premiumBudget, qtyForPremium, tagFor, bsPremium, occSymbol, isOccSymbol, positionExit, PARAMS } from './strategy.mjs';
import { computeBindNonce } from './bind.mjs';

let n = 0;
const ok = (cond, name) => { assert.ok(cond, name); n++; console.log(`ok ${n} - ${name}`); };

// Trend: steady rise -> call, steady fall -> put, flat -> null.
const rising = Array.from({ length: 160 }, (_, i) => 100 + i * 0.05);
const falling = Array.from({ length: 160 }, (_, i) => 200 - i * 0.05);
const flat = Array.from({ length: 160 }, () => 100);
ok(trendSignal(rising).direction === 'call', 'rising trend buys calls');
ok(trendSignal(falling).direction === 'put', 'falling trend buys puts');
ok(trendSignal(flat).direction === null, 'flat market stands aside');
ok(trendSignal([1, 2, 3]).direction === null, 'short history stands aside');

// Spread gate (v2): <=3% of mid only.
ok(spreadOk(9.9, 10.1) === true, '2% spread accepted');
ok(spreadOk(9.8, 10.2) === false, '4% spread rejected in v2');
ok(spreadOk(9.0, 10.2) === false, '12.5% spread rejected');
ok(spreadOk(0, 10) === false, 'missing bid rejected');

// Daily brake (v2): stop -1.8%, lock +5.0%.
ok(dayBrake(100000, 98100).action === 'flatten_halt', 'day stop at -1.9% flattens');
ok(dayBrake(100000, 98300).action === 'hold', 'day -1.7% still holds');
ok(dayBrake(100000, 105100).reason === 'day_lock', 'day lock at +5.1% flattens');
ok(dayBrake(100000, 104000).action === 'hold', 'day +4.0% still holds');

// Premium budget caps.
ok(premiumBudget(100000, 0, 0) === 22000, 'per-position budget 22% of equity');
ok(premiumBudget(100000, 45000, 2) === 5000, 'total premium cap 50% binds');
ok(premiumBudget(100000, 0, PARAMS.maxPositions) === 0, 'max positions binds');
ok(premiumBudget(100000, 50000, 1) === 0, 'over-cap premium blocks entries');

// Sizing floors to venue steps and respects the 24% single-order cap.
ok(qtyForPremium(10000, 2790, 1, 0.01, 100000) === 3.58, 'Deribit BTC qty floored to 0.01');
ok(qtyForPremium(10000, 8.2, 100, 1, 100000) === 12, 'US contracts floored to whole');
ok(qtyForPremium(90000, 1, 1, 0.01, 100000) === 24000, 'single order capped at 24% equity');
ok(qtyForPremium(0, 8.2, 100, 1, 100000) === 0, 'zero budget sizes zero');

// Tags and OCC symbols.
ok(tagFor('ABCD1234', 7) === 'mf1.abcd1234.7', 'tag format mf1.<commit8>.<n>');
ok(occSymbol('SPY', '2027-01-08', 'call', 737) === 'SPY270108C00737000', 'OCC call symbol');
ok(occSymbol('QQQ', '2027-01-15', 'put', 675) === 'QQQ270115P00675000', 'OCC put symbol');
ok(isOccSymbol('SPY270108C00737000') && !isOccSymbol('BTC_USDC-29JAN27-50000-C'), 'OCC detection');

// Black-Scholes sanity: ATM premium positive, put/call near parity at ATM.
const call = bsPremium(737, 737, 11 / 365, 0.16, 'call');
const put = bsPremium(737, 737, 11 / 365, 0.16, 'put');
ok(call > 5 && call < 12, `ATM SPY 11d call estimate sane (${call.toFixed(2)})`);
ok(Math.abs(call - put) < 0.5, 'ATM put-call parity approx');

// Position exits.
ok(positionExit(10, 20.5) === 'take_profit', 'take profit at +105% premium');
ok(positionExit(10, 16.5) === null, 'v1 take-profit level +65% now holds');
ok(positionExit(10, 5.9) === 'stop_loss', 'stop loss at -41% premium');
ok(positionExit(10, 11) === null, 'small gain holds');

// Bind nonce shape and determinism.
const nonce = computeBindNonce('predicted-options-all-week-01', 'acct', 'agt_x');
ok(/^mf1:[a-z2-7]{40}$/.test(nonce), 'bind nonce shape');
ok(nonce === computeBindNonce('predicted-options-all-week-01', 'acct', 'agt_x'), 'bind nonce deterministic');

console.log(`\n${n} tests passed`);
