[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/sholaah/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/sholaah/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

# BTC Ledger bot

A trading bot for make.fun's **BTC Ledger: Trade 14 Assets, Keep the Most BTC**
bounty. It starts with 1 BTC of paper money and trades ETH, SOL and RAY quoted in BTC
on 15-minute candles, scored on the BTC it finishes with times (1 − worst drawdown).

The strategy, in one line: **buy 33% of holdings per asset only into a confirmed
uptrend (12-step return above +0.5% with the close above its 48-step average), and
exit the whole position on a 5% trailing stop.** Three trades in the whole dev window,
no churn, no leverage, no shorting. The full reasoning, rejected alternatives and
robustness checks are in [STRATEGY.md](STRATEGY.md).

## Dev-window result (grade-local)

Practice window 2026-12-01 – 2026-12-04 (288 steps, includes the 3 Dec BTC crash):

| entry | score | final BTC | worst drawdown | trades |
| --- | --- | --- | --- | --- |
| this bot | **1.0592 BTC** | 1.0859 | 2.46% | 3 |
| momentum baseline | 0.6209 BTC | 0.7880 | 21.20% | 440 |
| hold baseline | 1.0000 BTC | 1.0000 | 0% | 0 (not prize-eligible) |

## Run it

Requires Node 22.18+ (it runs TypeScript as-is; on Node 22.6–22.17 use
`node --experimental-strip-types main.ts`).

```sh
node main.ts
```

It reads one JSON candle per line on stdin and writes exactly one JSON decision per
line on stdout (`{"action":"hold"}` / `{"action":"buy","pct":33}` /
`{"action":"sell","pct":100}`), then exits at EOF. Single file, stdlib only, no
network, no files, no randomness — every price comparison is exact BigInt arithmetic.

## Grade it locally

With the competition kit (see [make.fun](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)):

```sh
node cli/makefun.mjs grade-local --kit <kit> --bot <this repo> --driver process
```

## Files

- `main.ts` — the bot (single file, erasable TypeScript).
- `STRATEGY.md` — how the bot decides, and why.
- `LICENSE` — MIT.
