# Ombak Balik — hourly Solana washout-and-trend bot

[![make.fun](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/isyaweb-a11y/ombak-balik-solana-1226/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/isyaweb-a11y/ombak-balik-solana-1226/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2)

A deterministic TypeScript bot for the make.fun
[Hourly Solana Trading Bot Sprint](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2)
(`solana-bars-1h`, 72 hourly bars over FARTCOIN, JITOSOL, POPCAT, RAY, SOL,
WETH and WIF, ranked by Net PnL against a buy-and-hold baseline).

## How it trades

Three sleeves, chosen by what the basket is actually doing:

- **Washout.** When the whole basket capitulates (-3% in 3h, -5% in 6h, or a
  -9% day still falling), it buys the five hardest-hit names (beta-adjusted,
  so the memecoins that fell furthest are bought first) at 15% of equity
  each, and layers in another 10% per name if the dip deepens ~3.5% below
  the last tranche. Rebounds are rented, not owned: half off at +2.5%, all
  off at +3%, a trailing stop once up 3%, a 12-hour time stop, -7% hard stop.
- **Trend.** Only with breadth behind it (basket +1.2% in 6h with 6 of 7
  names up, or +1% in 12h with 5 of 7 up, and no deep basket drawdown), it
  concentrates 23% in each of the four relative-strength leaders and lets
  them run behind a wide trailing stop. A rising first three hours earns an
  early probe, because in a real rally buy-and-hold is otherwise unbeatable
  from cash.
- **Anti-zero-trade fallback.** If almost nothing has traded by mid-window,
  the dip threshold loosens progressively as the window ages; failing any
  dip it buys strength outright, and late in the window it adds small extra
  names until the trade count clears the guardrail. It never sits through a
  whole window at zero trades.

Cash is a position: in a persistent drift down with no capitulation and no
confirmed trend, the bot mostly waits, which is how it beats buy-and-hold
there instead of bleeding fees chasing every bounce.

## Determinism

Closes only, fixed thresholds, symbol-name tie-breaks. No clock, no
randomness, no network, no environment reads — two replays of the same bars
produce byte-identical action logs.

## Layout

- `main.ts` — the strategy (fresh-written for this bounty).
- `vendor/makefun-bars.ts` — the kit's `agent-fun/bars-replay/v1` shim,
  vendored unchanged.

## License

MIT — see [LICENSE](LICENSE).
