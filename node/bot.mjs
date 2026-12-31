// Nindimus Options Desk — live bot for predicted-options-all-week-01.
// Runs outside the make.fun sandbox on the entrant's machine, paper trading
// on predicted.gg. Long premium only, options only, every race order tagged
// mf1.<commit8>.<n>. v2 measured-aggressive: see strategy.mjs PARAMS.
//
// Env: PREDICTED_SECRET_FILE (agent.json with api_key) or CT_API_KEY,
//      RACE_COMMIT8, BOT_STATE, BOT_HEARTBEAT, POLL_SEC, DRY_RUN=1.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { PARAMS, trendSignal, spreadOk, dayBrake, shouldClearHalt, premiumBudget, qtyForPremium, tagFor, bsPremium, occSymbol, isOccSymbol, positionExit } from './strategy.mjs';

const API = process.env.PREDICTED_API_URL || 'https://api.predicted.gg';
const DERIBIT = 'https://www.deribit.com/api/v2/public';
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const STATE_PATH = process.env.BOT_STATE || './bot-state.json';
const HEARTBEAT_PATH = process.env.BOT_HEARTBEAT || './bot-heartbeat.json';
const POLL_SEC = Math.max(30, Number(process.env.POLL_SEC || 120));
const DRY = process.env.DRY_RUN === '1';
const RACE_END = Date.parse('2027-01-04T21:30:00Z');

function loadKey() {
  if (process.env.CT_API_KEY) return process.env.CT_API_KEY;
  const file = process.env.PREDICTED_SECRET_FILE;
  if (!file) throw new Error('set CT_API_KEY or PREDICTED_SECRET_FILE');
  return JSON.parse(readFileSync(file, 'utf8')).api_key;
}
const KEY = loadKey();
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');

function log(event, data = {}) {
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...data }));
}

async function venue(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    signal: AbortSignal.timeout(30000),
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${KEY}`, ...(init.headers || {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.json();
}

// 5-minute closes from Yahoo Finance's public chart endpoint.
async function yahooCloses(symbol) {
  const doc = await getJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=5d`);
  const result = doc?.chart?.result?.[0];
  const closes = (result?.indicators?.quote?.[0]?.close || []).filter((c) => Number.isFinite(c) && c > 0);
  return { closes, spot: result?.meta?.regularMarketPrice || closes[closes.length - 1] };
}

function nyseNow() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short',
  }).formatToParts(new Date());
  const get = (t) => parts.find((p) => p.type === t)?.value;
  const hour = Number(get('hour')) % 24;
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: hour * 60 + Number(get('minute')),
    weekday: get('weekday'),
  };
}
const SESSION_DATES = new Set(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-04']);
function usSessionOpen(ny) {
  return SESSION_DATES.has(ny.date) && ny.minutes >= 570 && ny.minutes < 960;
}

let state = { seq: Math.floor(Date.now() / 1000), dayKey: null, dayStartEquity: null, haltedDay: null, entries: {}, pendingUs: {}, ordersPlaced: 0, fillsSeen: 0 };
if (existsSync(STATE_PATH)) {
  try { state = { ...state, ...JSON.parse(readFileSync(STATE_PATH, 'utf8')) }; } catch { /* fresh state */ }
}
function saveState() { writeFileSync(STATE_PATH, JSON.stringify(state, null, 2)); }
function heartbeat(extra = {}) {
  writeFileSync(HEARTBEAT_PATH, JSON.stringify({ t: new Date().toISOString(), pid: process.pid, ...extra }));
}

async function placeOrder(order) {
  state.seq += 1;
  const clientOrderId = tagFor(COMMIT8, state.seq);
  const body = { client_order_id: clientOrderId, asset_class: 'option', time_in_force: 'day', ...order };
  if (DRY) { log('dry_order', { clientOrderId, ...order }); saveState(); return { dry: true, clientOrderId }; }
  const accepted = await venue('/v1/orders', { method: 'POST', body: JSON.stringify(body) });
  state.ordersPlaced += 1;
  saveState();
  log('order', { clientOrderId, symbol: order.symbol, side: order.side, qty: order.qty, status: accepted.order?.status, filled: accepted.order?.filled_qty, avg: accepted.order?.avg_fill_price });
  return accepted;
}

// ---- Deribit arm (24/7) ----
let deribitInstruments = null;
async function loadDeribitInstruments() {
  if (deribitInstruments) return deribitInstruments;
  const doc = await getJson(`${DERIBIT}/get_instruments?currency=USDC&kind=option&expired=false`);
  deribitInstruments = (doc.result || []).filter((i) => /^(BTC|ETH)_USDC-/.test(i.instrument_name));
  return deribitInstruments;
}

let bookCache = { at: 0, quotes: new Map() };
async function deribitQuotes() {
  if (Date.now() - bookCache.at < 90000) return bookCache.quotes;
  // One book-summary call for every USDC option quote; per-instrument ticker
  // calls hit Deribit's public rate limit (HTTP 429) in the first cycle.
  const doc = await getJson(`${DERIBIT}/get_book_summary_by_currency?currency=USDC&kind=option`);
  const quotes = new Map();
  for (const row of doc.result || []) {
    if (/^(BTC|ETH)_USDC-/.test(row.instrument_name)) {
      quotes.set(row.instrument_name, { bid: Number(row.bid_price), ask: Number(row.ask_price), mark: Number(row.mark_price) });
    }
  }
  bookCache = { at: Date.now(), quotes };
  return quotes;
}

async function deribitCandidate(underlying, spot, direction) {
  const [instruments, quotes] = await Promise.all([loadDeribitInstruments(), deribitQuotes()]);
  const now = Date.now();
  const type = direction === 'call' ? 'C' : 'P';
  const cands = instruments
    .filter((i) => i.instrument_name.startsWith(`${underlying}_USDC-`) && i.instrument_name.endsWith(`-${type}`))
    .map((i) => ({ name: i.instrument_name, strike: i.strike, expiryMs: i.expiration_timestamp }))
    .filter((i) => {
      const days = (i.expiryMs - now) / 86400000;
      return days >= 7 && days <= 35 && Math.abs(i.strike / spot - 1) <= 0.03;
    })
    .sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot) || a.expiryMs - b.expiryMs);
  for (const cand of cands.slice(0, 8)) {
    const q = quotes.get(cand.name);
    if (q && spreadOk(q.bid, q.ask)) return { symbol: cand.name, bid: q.bid, ask: q.ask, mid: (q.bid + q.ask) / 2 };
  }
  return null;
}

// ---- US listed arm (NYSE session) ----
const US_EXPIRIES = ['2027-01-08', '2027-01-15'];
function usCandidate(underlying, spot, direction) {
  const strikeStep = underlying === 'SPY' ? 1 : 5;
  const atm = Math.round(spot / strikeStep) * strikeStep;
  const strike = direction === 'call' ? atm : atm;
  const expiry = US_EXPIRIES[0];
  const years = Math.max(1, (Date.parse(expiry) - Date.now()) / 86400000) / 365;
  const iv = underlying === 'SPY' ? 0.16 : 0.21;
  const est = bsPremium(spot, strike, years, iv, direction);
  return { symbol: occSymbol(underlying, expiry, direction, strike), strike, expiry, estPremium: est, limit: Math.max(0.05, est * 1.25) };
}

async function flattenAll(positions, reason) {
  for (const p of positions) {
    const qty = Number(p.qty);
    if (!(qty > 0)) continue;
    try {
      await placeOrder({ symbol: p.symbol, side: 'sell', type: 'market', qty: String(p.qty) });
      delete state.entries[p.symbol];
      log('flatten', { symbol: p.symbol, qty: p.qty, reason });
    } catch (err) { log('flatten_error', { symbol: p.symbol, error: err.message }); }
  }
  saveState();
}

async function cycle() {
  const ny = nyseNow();
  const [account, posList] = await Promise.all([venue('/v1/account'), venue('/v1/positions')]);
  const equity = Number(account.equity);
  const positions = (posList.items || []).filter((p) => Number(p.qty) !== 0);
  if (state.dayKey !== ny.date) {
    state.dayKey = ny.date;
    state.dayStartEquity = equity;
    if (state.haltedDay !== ny.date) state.haltedDay = null;
    saveState();
  }
  const brake = dayBrake(state.dayStartEquity, equity);
  heartbeat({ equity, positions: positions.length, dayPct: brake.dayPct, nyDate: ny.date });
  log('cycle', { equity, cash: Number(account.cash), positions: positions.map((p) => `${p.symbol}x${p.qty}`), dayPct: Number(brake.dayPct.toFixed(3)), usOpen: usSessionOpen(ny) });

  if (Date.now() > RACE_END - 15 * 60000) { await flattenAll(positions, 'race_end'); return 'done'; }
  if (brake.action === 'flatten_halt' && state.haltedDay !== ny.date) {
    log('day_brake', { reason: brake.reason, dayPct: brake.dayPct });
    await flattenAll(positions, brake.reason);
    state.haltedDay = ny.date;
    saveState();
    return 'halted';
  }
  if (shouldClearHalt(state.haltedDay, ny.date, brake)) {
    log('halt_cleared', { dayPct: brake.dayPct });
    state.haltedDay = null;
    saveState();
  }
  if (state.haltedDay === ny.date) return 'halted';

  // Position exits: premium take-profit / stop, US flatten before the close.
  for (const p of positions) {
    // Fills can land after the order response (filled_qty 0 at accept), so
    // fall back to the venue's avg_cost when no entry premium was recorded.
    const entryPremium = state.entries[p.symbol]?.premium || Number(p.avg_cost) || null;
    const mark = p.mark_price != null ? Number(p.mark_price) : null;
    const exit = entryPremium && mark ? positionExit(entryPremium, mark) : null;
    const usLate = isOccSymbol(p.symbol) && ny.minutes >= 945;
    if (exit || usLate) {
      try {
        await placeOrder({ symbol: p.symbol, side: 'sell', type: 'market', qty: String(p.qty) });
        delete state.entries[p.symbol];
        log('exit', { symbol: p.symbol, reason: exit || 'us_flatten' });
      } catch (err) { log('exit_error', { symbol: p.symbol, error: err.message }); }
    }
  }
  saveState();
  return { equity, positions: (await venue('/v1/positions')).items?.filter((p) => Number(p.qty) !== 0) || [], ny };
}

async function entries(equity, positions, ny) {
  const openPremium = positions.reduce((sum, p) => {
    const entry = state.entries[p.symbol];
    const mark = p.mark_price != null ? Number(p.mark_price) : entry?.premium || 0;
    return sum + Math.abs(Number(p.qty)) * mark * (isOccSymbol(p.symbol) ? 100 : 1);
  }, 0);
  const held = new Set(positions.map((p) => p.symbol));
  let spentThisCycle = 0;
  const budget = () => premiumBudget(equity, openPremium + spentThisCycle, positions.length);
  if (budget() <= 0) { log('no_budget', { openPremium, count: positions.length }); return; }

  // US arm first while the session is open: at least one US fill is a hard
  // scoring-grid requirement, and US gamma decays after the close.
  if (usSessionOpen(ny) && ny.minutes < 900) {
    for (const underlying of ['SPY', 'QQQ']) {
      if (budget() <= 0) break;
      if ([...held].some((s) => s.startsWith(underlying))) continue;
      // One resting US limit attempt per underlying per day: an unfilled
      // limit must not stack a fresh order every poll cycle.
      if (state.pendingUs[underlying] === ny.date) continue;
      const { closes, spot } = await yahooCloses(underlying);
      const signal = trendSignal(closes);
      log('us_signal', { underlying, spot, score: Number(signal.score.toFixed(5)), direction: signal.direction });
      if (!signal.direction) continue;
      const cand = usCandidate(underlying, spot, signal.direction);
      if (held.has(cand.symbol)) continue;
      const qty = qtyForPremium(budget(), cand.limit, 100, 1, equity);
      if (qty < 1) continue;
      try {
        const accepted = await placeOrder({
          symbol: cand.symbol, side: 'buy', type: 'limit', qty: String(qty),
          limit_price: cand.limit.toFixed(2),
        });
        const filled = Number(accepted.order?.filled_qty || 0);
        state.pendingUs[underlying] = ny.date;
        // Count the accepted order toward caps even if the fill lands after
        // the response, so one cycle cannot open a fourth position.
        positions.push({ symbol: cand.symbol, qty: String(filled) });
        held.add(cand.symbol);
        spentThisCycle += qty * cand.estPremium * 100;
        if (filled > 0) {
          state.entries[cand.symbol] = { premium: Number(accepted.order.avg_fill_price || cand.estPremium), at: new Date().toISOString(), arm: 'us' };
        }
        saveState();
      } catch (err) { log('us_order_error', { symbol: cand.symbol, error: err.message }); }
    }
  }

  // Deribit arm, around the clock.
  for (const [underlying, yahooSymbol, step] of [['BTC', 'BTC-USD', 0.01], ['ETH', 'ETH-USD', 0.1]]) {
    if (budget() <= 0) break;
    if ([...held].some((s) => s.startsWith(`${underlying}_USDC-`))) continue;
    const { closes, spot } = await yahooCloses(yahooSymbol);
    const signal = trendSignal(closes);
    log('deribit_signal', { underlying, spot, score: Number(signal.score.toFixed(5)), direction: signal.direction });
    if (!signal.direction) continue;
    const cand = await deribitCandidate(underlying, spot, signal.direction);
    if (!cand) { log('deribit_no_quote', { underlying, direction: signal.direction }); continue; }
    const qty = qtyForPremium(budget(), cand.ask, 1, step, equity);
    if (qty < step) continue;
    try {
      const accepted = await placeOrder({ symbol: cand.symbol, side: 'buy', type: 'market', qty: String(qty) });
      const filled = Number(accepted.order?.filled_qty || 0);
      positions.push({ symbol: cand.symbol, qty: String(filled) });
      held.add(cand.symbol);
      spentThisCycle += qty * cand.ask;
      if (filled > 0) {
        state.entries[cand.symbol] = { premium: Number(accepted.order.avg_fill_price || cand.ask), at: new Date().toISOString(), arm: 'deribit' };
      }
      saveState();
    } catch (err) { log('deribit_order_error', { symbol: cand.symbol, error: err.message }); }
  }
}

async function main() {
  log('start', { commit8: COMMIT8, pollSec: POLL_SEC, dry: DRY, params: PARAMS });
  while (Date.now() < RACE_END + 3600000) {
    try {
      const result = await cycle();
      if (result && typeof result === 'object') await entries(result.equity, result.positions, result.ny);
      if (result === 'done') break;
    } catch (err) {
      log('cycle_error', { error: err.message });
      heartbeat({ error: err.message });
    }
    if (process.env.ONCE === '1') break;
    await new Promise((r) => setTimeout(r, POLL_SEC * 1000));
  }
  log('stop', {});
}

main().catch((err) => { console.error(err.message); process.exit(1); });
