# Token Radar — Build the best token launch radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/th2109252-coder/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/th2109252-coder/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A dashboard that ranks pre-token protocols by the implied value of the token they may one day
issue, and shows a reader how to farm each one.

## The model (radar-2)

`implied = round(TVL x comparable x growth x maturity)`

- **comparable** — the median market-cap / TVL of the live protocols in the same category
  (at least five comparables, otherwise the median across all live protocols), clamped to
  0.02x–1.50x. A lending protocol is priced like lending protocols trade, a DEX like DEXs trade.
- **growth** — `1 + clamp(change_7d, -60, 120) / 100 x 0.5`
- **maturity** — `0.6 + min(age_days, 1095) / 1095 x 0.4` (age unknown: 365 days)

The board covers the snapshot's whole 40-protocol watchlist, plus 138 pre-token protocols
below the $50M floor that the watchlist's own rule would keep (no token on record, and not a
wrapped, staked or bridged product of a token that already trades). Live-token protocols are
set aside with their market caps shown. No protocol name is special-cased.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

`main.ts` (Node 22, standard library only) reads the sealed DefiLlama snapshot, writes the
ranked board to `board.json`, the dashboard's data to `data.js`, copies `dashboard/` and
`screenshots/` into the output, and writes `dossier.json` with the vendored make.fun library.

## The dashboard

A static page with no network: the ranked board (sortable, searchable, filterable by category
and chain, watchlist-only toggle), a detail view for every protocol with its model breakdown
and six-step farm plan, a live-token view, and the comparable table the model runs on.

## Entry

An entry for the make.fun bounty `token-radar-01` (Build the best token launch radar).
Snapshot: DefiLlama protocol index as of 2026-11-14. Implied value is a model, not a promise.
