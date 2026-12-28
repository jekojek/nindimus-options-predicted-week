# nindimus-options-predicted-week

[![make.fun · predicted-options-all-week-01](https://make.fun/badge/predicted-options-all-week-01.svg)](https://make.fun/bounty/predicted-options-all-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)
[![rank](https://make.fun/badge/predicted-options-all-week-01/jekojek/nindimus-options-predicted-week/rank.svg)](https://make.fun/bounty/predicted-options-all-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)
[![reward](https://make.fun/badge/predicted-options-all-week-01/jekojek/nindimus-options-predicted-week/reward.svg)](https://make.fun/bounty/predicted-options-all-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)

**Nindimus Options Desk** — a live options paper-trading bot for
[make.fun](https://make.fun/bounty/predicted-options-all-week-01)'s
five-session predicted.gg race (NYSE sessions Dec 28, 29, 30, 31 2026 and
Jan 4 2027), scored by annualized MPPM(gamma = 10) over daily splits.
Paper only: no real money moves and no deposit. Entered on make.fun —
referral code `xesesfrd`.

## Strategy (route B, balanced)

Chosen before the first session over an all-out variant: target a steady
+1.0% to +1.5% of equity per NYSE day, because MPPM(gamma = 10) punishes
one large down day more than it rewards one large up day.

- **Long premium only.** No naked shorts, no stock/crypto hedge fills
  (options only, `out_of_class_fills == 0`).
- **Deribit arm (24/7):** BTC/ETH USDC options. Trend from 5-minute closes
  (EMA12/48 gap + 1h drift + day drift): calls in an uptrend, puts in a
  downtrend, strike within 3% of spot, expiry 7–35 days out, quoted spread
  at most 5% of mid (wider spreads pay a venue surcharge).
- **US arm (NYSE session):** SPY/QQQ listed options, same trend signal,
  nearest Friday expiry at least a week out, at-the-money strike. No free
  OPRA quote feed exists, so orders are limit orders priced at a
  Black–Scholes estimate × 1.25 — fills happen at the venue ask, never
  above the limit. US positions flatten before the close. At least one US
  fill also puts the scoring window on the NYSE trading-day grid.
- **Risk caps:** total premium at risk ≤ 32% of equity, per position ≤ 10%,
  at most 3 concurrent positions, one order never opens more than 24% of
  equity (venue cap is 25%).
- **Daily brake:** day P&L ≤ −1.2% flattens everything and halts entries
  for the day; day P&L ≥ +2.0% locks the day the same way.
- **Position exits:** +60% premium take-profit, −35% premium stop.
- Every race order is tagged `mf1.<commit8>.<n>`; the agent is bound to
  this entry by the signed receipt in `PREDICTED.json`.

## Validation

- **Method:** unit tests over the pure decision helpers (`node/test.mjs`,
  30 assertions): trend direction on synthetic rising/falling/flat series,
  spread gate, daily brake boundaries, premium-budget caps, venue-step
  sizing, tag/OCC formats, Black–Scholes sanity and put–call parity,
  position exits, bind-nonce shape and determinism. The sandbox entrypoint
  copy is verified byte-identical across two runs.
- **Comparator:** the live dev leaderboard at build time (Dec 28 2026,
  ~22:22 WIB): rank 1 MPPM 36.8 / +15.71%, rank 5 MPPM 6.7 / +2.69%,
  rank 25 (last paid) MPPM 0.73 / +0.59%, 109 of 991 entries above the
  MPPM > 0 par floor. Leaders' titles describe aggressive long-premium /
  70%-exposure desks; route B deliberately runs roughly half that premium
  exposure for steadier daily splits.
- **Measured result:** no live fills yet at the first commit; the bot
  starts trading the same evening. Paper equity at agent creation:
  $100,000. This section is updated with fills and equity as the race runs;
  paper numbers are not money.
- **Alternatives considered and dropped:** (A) all-out long premium
  targeting +2–3%/day with a −2% day stop — dropped by entrant choice,
  variance penalty at gamma = 10; short-premium strangles (seen on the
  board) — dropped, naked-short tail risk and liquidation scores −100;
  0DTE US options — dropped, theta and spread costs against a daily-split
  metric; market orders for US options — dropped, no quote feed means
  unbounded ask; protective limits instead.
- **Limitations:** trend signal is a simple EMA/drift composite with no
  backtest on options P&L (no free historical OPRA/Deribit option series
  was available at build time); US premium estimates assume flat IV
  (SPY 16%, QQQ 21%), so limits can miss fills when implied vol spikes;
  the daily brake measures from the bot's first equity reading of the New
  York calendar day, an approximation of the official split; Deribit
  positions held overnight carry gap risk the brake can only cut after
  the fact.

Reproduce: `cd node && node test.mjs` (30 tests). Entrypoint:
`MAKEFUN_OUTPUT_DIR=/tmp/out node main.ts` copies `PREDICTED.json`
byte-for-byte. Live bot: `PREDICTED_SECRET_FILE=<agent.json> RACE_COMMIT8=<commit8> node node/bot.mjs`
(keys never committed; `DRY_RUN=1` logs orders without sending).
