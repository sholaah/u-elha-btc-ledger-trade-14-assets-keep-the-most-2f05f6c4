// BTC Ledger bot: single-stage trend entry with a wide trailing stop, per asset.
//
// Idea (see STRATEGY.md): the score is final BTC times (1 - worst drawdown), so a trade must
// earn its 0.3% fee twice over (in and out) and must not drag the equity curve down. This bot
// therefore trades rarely and only into a confirmed uptrend in the alt/BTC ratio, and exits on
// a trailing stop instead of trying to time the top:
//
//   - Entry: buy 33% of total holdings when the 12-step (3h) return tops +0.5% and the close
//     sits above its 48-step (12h) simple moving average. All three assets are independent, so
//     the bot is at most ~99% invested.
//   - Trailing stop: sell 100% when the close falls more than 5% below the highest close (or
//     fill open) seen since entry.
//   - No new entries in the last five steps: an order decided on the last step never fills,
//     and a late entry has no time to earn its fees back.
//
// Every trade is at least 20% of total holdings, as the rules require. The bot keeps an exact
// mirror of the replay's ledger (BTC balance, quantities, pending orders, latest closes) so it
// only issues orders the replay will accept: a buy is skipped when its spend would exceed the
// BTC balance less the buys still waiting to fill, and a sell is skipped when nothing is left
// to sell. Every price comparison is exact BigInt arithmetic on the integer pBTC strings the
// replay sends; no float ever touches a price, and there is no randomness at all, so the two
// grading runs agree line for line.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON candle per stdin line, one JSON decision per
// stdout line, answered before the next line arrives; stdin closes at the end and the bot
// exits. An order fills at the next candle's open, so an order decided on an asset's line is
// treated as filled when that asset's next line closes exactly 15 minutes later; a later
// line means the asset had no candle at the next step and the order was rejected, so the
// position state does not change. A malformed line is answered with a hold.

const STEP_MS = 900_000; // one 15-minute step, in ms
const QTY_PER_UNIT = 10n ** 12n;
const BUY_PCT = 33;
const SELL_PCT = 100;
const ENTER_N = 12; // entry lookback, in steps (3h)
const SMA_N = 48; // trend-average lookback, in steps (12h)
const MIN_HISTORY = 49; // prior closes needed before any entry (covers all lookbacks)
const LAST_ENTRY_STEP = 283; // no new entries once an asset has seen this many closes
const HOLD = { action: 'hold' } as const;

/** valueOf(q, p) = floor(q * p / 10^12): the pBTC q units are worth at price p. */
function valueOf(qty: bigint, price: bigint): bigint {
  return (qty * price) / QTY_PER_UNIT;
}
/** netOfFee(x) = floor(x * 9970 / 10000): the 0.3% fee. */
function netOfFee(x: bigint): bigint {
  return (x * 9970n) / 10000n;
}

/** One asset's state: its prior closes, whether it holds some, a pending order, its peak. */
interface AssetState {
  closes: bigint[];
  held: boolean;
  pending: { side: 'buy' | 'sell'; amount: bigint; t: number } | null;
  peak: bigint;
}

const assets = new Map<string, AssetState>();
let btc = 10n ** 12n; // the BTC balance, in pBTC; starts at 1 BTC
const qty = new Map<string, bigint>();

function stateFor(asset: string): AssetState {
  let s = assets.get(asset);
  if (s === undefined) {
    s = { closes: [], held: false, pending: null, peak: 0n };
    assets.set(asset, s);
    qty.set(asset, 0n);
  }
  return s;
}

/** Total holdings E: the BTC balance plus every position at its latest close, no fee. */
function equity(): bigint {
  let e = btc;
  for (const [a, q] of qty) {
    if (q > 0n) {
      const st = assets.get(a) as AssetState;
      e += valueOf(q, st.closes[st.closes.length - 1] as bigint);
    }
  }
  return e;
}

/** Sum of the last n entries of an array (n <= array length). */
function sumLast(xs: bigint[], n: number): bigint {
  let s = 0n;
  for (let i = xs.length - n; i < xs.length; i++) s += xs[i] as bigint;
  return s;
}

/** Read one stdin line as a candle, or null when the line is not a readable candle. */
function readCandle(line: string): { asset: string; t: number; open: bigint; close: bigint } | null {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(line);
  } catch {
    // Not JSON: keep the null and reject below.
  }
  if (parsed === null || typeof parsed !== 'object') return null;
  const fields = parsed as { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  const asset = fields.asset;
  const t = fields.t;
  const open = fields.open;
  const close = fields.close;
  if (typeof asset !== 'string') return null;
  if (!Number.isSafeInteger(t)) return null;
  if (typeof open !== 'string' || typeof close !== 'string') return null;
  if (!/^\d{1,20}$/.test(open) || !/^\d{1,20}$/.test(close)) return null;
  return { asset, t: t as number, open: BigInt(open), close: BigInt(close) };
}

/**
 * Settle a pending order that filled at this candle's open. A sell turns the whole pending
 * quantity into BTC at the open, fee taken, and clears the position; a buy spends its amount
 * for units at the open and records the fill open as the trailing peak. A buy whose quantity
 * floors to zero takes nothing and leaves the position exactly as it was.
 */
function applyFill(
  asset: string,
  st: AssetState,
  p: { side: 'buy' | 'sell'; amount: bigint; t: number },
  open: bigint,
): void {
  if (p.side === 'sell') {
    const gross = valueOf(p.amount, open);
    const proceeds = netOfFee(gross);
    qty.set(asset, (qty.get(asset) as bigint) - p.amount);
    btc += proceeds;
    st.held = false;
    return;
  }
  const q = (QTY_PER_UNIT * netOfFee(p.amount)) / open;
  if (q <= 0n) return;
  btc -= p.amount;
  st.peak = open;
  st.held = true;
  qty.set(asset, (qty.get(asset) as bigint) + q);
}

/**
 * The decision for one candle line. Prices are compared as exact integers:
 *   12-step return > +0.5%   <=>  200 * close > 201 * close12Ago
 *   close above SMA-48       <=>  48 * close > sum of the last 48 closes
 *   5% below the peak        <=>  20 * close < 19 * peak
 */
function decide(line: string): object {
  const candle = readCandle(line);
  if (candle === null) return HOLD;
  const asset = candle.asset;
  const st = stateFor(asset);
  const now = candle.t;
  const o = candle.open;
  const cl = candle.close;

  // The order decided on this asset's previous line filled at this candle's open only when
  // this is the very next step; a later line means no candle at the next step, so the order
  // was rejected and the position is unchanged. Apply the fill to the mirrored ledger.
  const p = st.pending;
  st.pending = null;
  if (p !== null && now === p.t + STEP_MS) applyFill(asset, st, p, o);

  const closes = st.closes;
  let answer: object = HOLD;
  if (closes.length >= MIN_HISTORY) {
    if (st.held) {
      // In a position: raise the trailing peak, then check the stop.
      if (cl > st.peak) st.peak = cl;
      if (20n * cl < 19n * st.peak) {
        // Sell 100%: the amount is the whole position when the want covers it, as the
        // replay computes it; skip only when nothing is left to sell. (At most one order
        // per asset can be pending, and it was resolved above, so the whole position is
        // still held here.)
        const left = qty.get(asset) as bigint;
        if (left > 0n) {
          const want = equity(); // pct 100: want = E
          const q = (want * QTY_PER_UNIT) / cl;
          if (q > 0n) {
            st.pending = { side: 'sell', amount: q >= left ? left : q, t: now };
            answer = { action: 'sell', pct: SELL_PCT };
          }
        }
      }
    } else if (
      closes.length < LAST_ENTRY_STEP &&
      200n * cl > 201n * (closes[closes.length - 1 - ENTER_N] as bigint) &&
      48n * cl > sumLast(closes, SMA_N)
    ) {
      // Buy 33%: skip when the spend would exceed the BTC balance less the buys still
      // waiting to fill, exactly as the replay rejects it.
      const want = (equity() * BigInt(BUY_PCT)) / 100n;
      const waiting = [...assets.values()].reduce(
        (s, a) => (a.pending !== null && a.pending.side === 'buy' ? s + a.pending.amount : s),
        0n,
      );
      if (want <= btc - waiting) {
        st.pending = { side: 'buy', amount: want, t: now };
        answer = { action: 'buy', pct: BUY_PCT };
      }
    }
  }
  closes.push(cl);
  return answer;
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8: a "\r" stays inside its line
 * (the replay never sends one), an empty line is a line, and a last line with no newline is
 * yielded too. Each is answered before the next is read on. Chunks gather in one buffer that
 * shrinks as its lines are handed out.
 */
async function* readLines() {
  let pending: Buffer | null = null;
  for await (const block of process.stdin as AsyncIterable<Buffer>) {
    pending = pending === null ? block : Buffer.concat([pending, block]);
    for (;;) {
      const cut = pending.indexOf(0x0a);
      if (cut < 0) break;
      yield pending.subarray(0, cut).toString();
      pending = pending.subarray(cut + 1);
    }
  }
  if (pending !== null && pending.length > 0) yield pending.toString();
}

for await (const line of readLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per line in, in lockstep.
  const out = `${JSON.stringify(decide(line))}\n`;
  if (!process.stdout.write(out)) {
    await new Promise((resolve) => process.stdout.once('drain', resolve));
  }
}
