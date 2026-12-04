# Strategy

## The game in one paragraph

The bot starts with 1 BTC of paper money and trades ETH, SOL and RAY quoted in BTC on
15-minute candles. Every trade pays a 0.3% fee, every trade must be at least 20% of total
holdings, and orders fill at the *next* candle's open. The score is the final BTC times
(1 − worst drawdown), so a trade has to earn its round-trip fee *and* survive the
drawdown it creates. That arithmetic drives everything below: trade rarely, only into a
confirmed move, and get out on a mechanical stop instead of hoping a loser recovers.

## Signals

Each asset is handled independently, using only its own closes. All comparisons are exact
integer (BigInt) arithmetic on the pBTC price strings; no float ever touches a price, and
there is no randomness, so the two grading runs agree on every line.

- **Entry — buy 33% of total holdings** when, after at least 49 prior closes:
  - the 12-step (3h) return is above +0.5% (`200 * close > 201 * close 12 steps ago`), and
  - the close is above its 48-step (12h) simple moving average
    (`48 * close > sum of the last 48 closes`).

  The two conditions together mean: the asset is rising *now* and is above its half-day
  trend. A single-candle spike does not qualify; a slow drift below its average does not
  qualify. With three assets at 33% each, the bot is at most ~99% invested.
- **Exit — sell 100%** when the close falls more than 5% below the highest close (or the
  fill open) seen since entry — a trailing stop. There is no profit target and no
  moving-average exit: in testing, exits on a moving-average cross whipsawed the bot out
  of the very rallies it had caught, while the wide trailing stop rode through the
  1–2.5% pullbacks inside a real trend and still cut a genuine reversal within ~5%.
- **No new entries in the last five steps.** An order decided on the last step never
  fills, and a probe opened with hours left has no time to earn its fees back.

## Why this shape, and what was rejected

- **The momentum baseline** (buy 20% on any up candle, sell 100% on any down candle)
  trades 440 times in the dev window and pays 0.23 BTC in fees alone. It scores 0.621.
  Churn is the enemy; this bot makes 3 trades.
- **Buy-and-hold** scores well when alts rally against BTC (1.055 for an equal basket,
  1.069 for ETH alone in the dev window) but has no defence at all: on the dev window
  played backwards — a 9% alt decline first, then chop — the basket scores 0.820. This
  bot scores 0.969 there, because the trailing stop exits each position after a 5% fall
  from its peak and the entry rule does not re-buy a falling market.
- **A two-stage entry** (20% probe, then a top-up on confirmation) was tested and
  dropped: the top-up has to be at least 20% of holdings to be a legal order, which
  would push a three-asset book over 100%, and the version with a legal top-up scored
  no better than the single 33% stage.
- **A starter position at step 0** was tested and dropped: it adds chop losses in flat
  windows and much worse drawdown in falling ones, for no gain in a rally.

## State tracking

The bot keeps an exact mirror of the replay's ledger: BTC balance, quantities, pending
orders and latest closes, updated with the same integer arithmetic the rules specify
(`value = floor(q * p / 10^12)`, 0.3% fee). An order fills at the next candle's open, so
an order is treated as filled when the asset's next line closes exactly 15 minutes
later; a later line means the asset had no candle at the next step and the order was
rejected. Before issuing a buy, the bot checks the spend against the mirrored BTC
balance less the buys still waiting to fill, exactly as the replay rejects it — so it
never issues an order it knows will be rejected, and its internal state can never drift
from the replay's.

## Dev-window results (grade-local, process driver)

Practice window 2026-12-01T00:15Z – 2026-12-04T00:00Z, 288 steps, includes the 3 Dec
BTC crash (alts rallied ~9–12% against BTC on day 3):

| entry | score (BTC) | final BTC | worst drawdown | trades |
| --- | --- | --- | --- | --- |
| this bot (v2) | **1.0592** | 1.0859 | 2.46% | 3 |
| momentum baseline | 0.6209 | 0.7880 | 21.20% | 440 |
| hold baseline | 1.0000 | 1.0000 | 0% | 0 (not prize-eligible) |
| equal basket buy-and-hold | 1.0548 | 1.0818 | 2.50% | 3 |

## Robustness for the unseen final window

The final window (2026-12-11 – 2026-12-14) is a different three days, so the bot was
checked on slices and transformations of the dev window rather than tuned to a single
number:

- **Chop only (days 1–2):** score 0.967 — the bot loses ~3% when there is no trend to
  catch, roughly the cost of one false entry per asset plus fees.
- **Dev window reversed (rally becomes a 9% decline, then chop):** score 0.969, worst
  drawdown 2.12% — against 0.820 for buy-and-hold. The stop is what buys this.
- **Parameter sensitivity is flat:** entry thresholds of +0.5%/+0.7%/+1.0% on the
  12-step return score 1.059/1.058/1.053, and trailing stops of 3–8% all score within
  0.001 of each other. Nothing in the design sits on a knife-edge parameter.

The honest limits: the bot can only be long alts or in cash, so in a window where alts
fall steadily against BTC with no 5%-deep bounces, it exits and finishes near 1.0
minus small entry losses — it cannot profit from the fall. And if a rally starts in
the first 12 hours, before 49 closes of history exist, it enters late and catches only
part of it. Both are accepted as the price of not overfitting to one three-day sample.

## Execution

`node main.ts` — one file, Node 22, stdlib only, no imports beyond Node builtins. Reads
candle lines on stdin, writes exactly one JSON decision per line on stdout, exits at
EOF. No network, no files, no randomness, negligible memory (a few hundred BigInts).
