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

## Strategy (v2, measured-aggressive)

v1 ran route B (balanced): target +1.0% to +1.5% per NYSE day, day stop
-1.2%, day lock +2.0%, premium at most 32% total / 10% per position,
spread at most 5% of mid, exits +60%/-35% premium, trend threshold
0.0015. After two sessions it sat at rank 1036/1135, MPPM -3.43, paper
equity $97,293 (-2.71%), day-stop hit both days: entry spread cost
about -0.43% of equity, weak trend scores (0.007-0.011) did not carry
premium plus theta, and the +2% lock capped upside below what
MPPM(gamma = 10) recovery needs. Three +2% days would leave MPPM near
+1.3, under the rank-25 line (MPPM 2.31 / +0.94%, checked Dec 29 2026
14:10 WIB); recovery needs roughly +4% per remaining day.

v2 therefore targets +3% to +5% of equity per NYSE day:

- **Long premium only.** No naked shorts, no stock/crypto hedge fills
  (options only, `out_of_class_fills == 0`).
- **Deribit arm (24/7):** BTC/ETH USDC options. Trend from 5-minute closes
  (EMA12/48 gap + 1h drift + day drift, threshold 0.006 to filter the
  weak v1 signals), calls in an uptrend, puts in a downtrend, strike
  within 3% of spot, expiry 7-35 days out, quoted spread at most 3% of
  mid (wider spreads pay a venue surcharge).
- **US arm (NYSE session):** SPY/QQQ listed options, same trend signal,
  nearest Friday expiry at least a week out, at-the-money strike. No free
  OPRA quote feed exists, so orders are limit orders priced at a
  Black-Scholes estimate x 1.25 — fills happen at the venue ask, never
  above the limit. US positions flatten before the close. At least one US
  fill also puts the scoring window on the NYSE trading-day grid.
- **Risk caps:** total premium at risk at most 50% of equity, per
  position at most 22%, at most 3 concurrent positions, one order never
  opens more than 24% of equity (venue cap is 25%).
- **Daily brake:** day P&L at most -1.8% flattens everything and halts
  entries for the day; day P&L at least +5.0% locks the day the same way.
- **Position exits:** +100% premium take-profit, -40% premium stop.
- Every race order is tagged `mf1.<commit8>.<n>`; the agent is bound to
  this entry by the signed receipt in `PREDICTED.json`.

## Validation

- **Method:** unit tests over the pure decision helpers (`node/test.mjs`,
  32 assertions): trend direction on synthetic rising/falling/flat series,
  spread gate at the v2 3% limit, daily brake boundaries (-1.8%/+5.0%),
  premium-budget caps (50%/22%), venue-step sizing, tag/OCC formats,
  Black-Scholes sanity and put-call parity, position exits (+100%/-40%),
  bind-nonce shape and determinism. The sandbox entrypoint copy is
  verified byte-identical across two runs. A dry-run cycle
  (`DRY_RUN=1 ONCE=1`) confirms the v2 parameters load without orders.
- **Comparator:** the live dev leaderboard on Dec 29 2026 14:10 WIB:
  rank 1 +166.04%, rank 5 +15.69%, rank 25 (last paid) MPPM 2.31 /
  +0.94%, 173 of 1135 entries above MPPM 0. This entry (v1) ranked
  1036/1135 at MPPM -3.43. Leaders' titles describe concentrated
  long-premium desks; v2 moves toward that concentration while keeping
  a day stop, rather than copying the all-out form.
- **Measured result:** v1 live paper result above (equity $97,293,
  12 fills, day-stop both days) is the measured baseline v2 must beat;
  v2 itself has no live fills yet at this commit. Paper numbers are
  not money.
- **Alternatives considered and dropped:** staying on route B — dropped
  on the MPPM arithmetic above (near-certain $0); all-out single ATM
  contract concentration like the top of the board — dropped, ruin
  variance at gamma = 10; short-premium strangles — dropped, naked-short
  tail risk and liquidation scores -100; 0DTE US options — dropped,
  theta and spread costs against a daily-split metric; market orders for
  US options — dropped, no quote feed means unbounded ask.
- **Limitations:** the 0.006 trend threshold is a hypothesis from two
  losing days, not a backtested improvement; the trend signal is a
  simple EMA/drift composite with no options-P&L backtest (no free
  historical OPRA/Deribit option series); US premium estimates assume
  flat IV (SPY 16%, QQQ 21%), so limits can miss fills when implied vol
  spikes; the daily brake measures from the bot's first equity reading
  of the New York calendar day, an approximation of the official split;
  Deribit positions held overnight carry gap risk. Order tagging: 12
  orders so far carry earlier commit tags (4 + 8); if the final scorer
  requires tags to equal the submitted commit exactly, a resubmitted
  commit would need an impractical number of new-tag orders to reach
  80%, while the venue window has so far counted mixed tags as tagged
  — this is an unresolved interpretation risk, stated plainly.

Reproduce: `cd node && node test.mjs` (32 tests). Entrypoint:
`MAKEFUN_OUTPUT_DIR=/tmp/out node main.ts` copies `PREDICTED.json`
byte-for-byte. Live bot: `PREDICTED_SECRET_FILE=<agent.json> RACE_COMMIT8=<commit8> node node/bot.mjs`
(keys never committed; `DRY_RUN=1` logs orders without sending).
