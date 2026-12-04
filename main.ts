// BTC Ledger bot: two-stage trend entry with a wide trailing stop, one asset at a time.
//
// Idea (see STRATEGY.md): the score is final BTC times (1 - worst drawdown), so a trade must
// earn its 0.3% fee twice over (in and out) and must not drag the equity curve down. This bot
// therefore trades rarely and only into a confirmed uptrend in the alt/BTC ratio, in two stages
// per asset, and exits on a trailing stop instead of trying to time the top.
//
//   - Probe: buy 20% of total holdings when the 12-step (3h) return tops +0.5% and the close
//     sits above its 48-step (12h) simple moving average.
//   - Scale-in: buy a further 13% (33% of holdings in total) when the 48-step return tops
//     +1.5% while still above the 48-step average.
//   - Trailing stop: sell 100% when the close falls more than 5% below the highest close (or
//     fill open) seen since entry.
//   - No new entries in the last five steps: an order decided on the last step never fills,
//     and a late probe has no time to earn its fees back.
//
// All three assets are handled independently, so the bot is at most ~99% invested and each
// position carries its own stop. Every price comparison is exact BigInt arithmetic on the
// integer pBTC strings the replay sends; no float ever touches a price, and there is no
// randomness at all, so the two grading runs agree line for line.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON candle per stdin line, one JSON decision per
// stdout line, answered before the next line arrives; stdin closes at the end and the bot
// exits. An order fills at the next candle's open, so an order decided on an asset's line is
// treated as filled when that asset's next line closes exactly 15 minutes later; a later
// line means the asset had no candle at the next step and the order was rejected, so the
// position state does not change. A malformed line is answered with a hold.

const STEP_MS = 15 * 60_000;
const PROBE_PCT = 20;
const TOPUP_PCT = 13; // probe + top-up = 33% of total holdings per asset
const SELL_PCT = 100;
const ENTER_N = 12; // probe lookback, in steps (3h)
const CONFIRM_N = 48; // scale-in lookback, in steps (12h)
const SMA_N = 48; // trend-average lookback, in steps (12h)
const MIN_HISTORY = 49; // prior closes needed before any entry (covers all lookbacks)
const LAST_ENTRY_STEP = 283; // no new entries once an asset has seen this many closes
const HOLD = { action: 'hold' } as const;

/** One asset's state: its prior closes, its position stage, a pending order, and its peak. */
interface AssetState {
  closes: bigint[];
  stage: 0 | 1 | 2;
  pending: { side: 'buy' | 'sell'; stage: 0 | 1 | 2; t: number } | null;
  peak: bigint;
}

const assets = new Map<string, AssetState>();

function stateFor(asset: string): AssetState {
  let s = assets.get(asset);
  if (s === undefined) {
    s = { closes: [], stage: 0, pending: null, peak: 0n };
    assets.set(asset, s);
  }
  return s;
}

/** Sum of the last n entries of an array (n <= array length). */
function sumLast(xs: bigint[], n: number): bigint {
  let s = 0n;
  for (let i = xs.length - n; i < xs.length; i++) s += xs[i] as bigint;
  return s;
}

/**
 * The decision for one candle line. Prices are compared as exact integers:
 *   12-step return > +0.5%   <=>  200 * close > 201 * close12Ago
 *   48-step return > +1.5%   <=>  200 * close > 203 * close48Ago
 *   close above SMA-48       <=>  48 * close > sum of the last 48 closes
 *   5% below the peak        <=>  20 * close < 19 * peak
 */
function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const st = stateFor(asset);
  const now = t as number;
  const o = BigInt(open);
  const cl = BigInt(close);

  // The order decided on this asset's previous line filled at this candle's open only when
  // this is the very next step; a later line means no candle at the next step, so the order
  // was rejected and the position is unchanged.
  if (st.pending !== null) {
    if (now === st.pending.t + STEP_MS) {
      if (st.pending.side === 'buy') {
        st.stage = st.pending.stage;
        st.peak = o;
      } else {
        st.stage = 0;
      }
    }
    st.pending = null;
  }

  const closes = st.closes;
  let answer: object = HOLD;
  if (closes.length >= MIN_HISTORY) {
    if (st.stage > 0) {
      // In a position: raise the trailing peak, then check the stop, then the scale-in.
      if (cl > st.peak) st.peak = cl;
      if (20n * cl < 19n * st.peak) {
        st.pending = { side: 'sell', stage: 0, t: now };
        answer = { action: 'sell', pct: SELL_PCT };
      } else if (
        st.stage === 1 &&
        closes.length < LAST_ENTRY_STEP &&
        200n * cl > 203n * (closes[closes.length - 1 - CONFIRM_N] as bigint) &&
        48n * cl > sumLast(closes, SMA_N)
      ) {
        st.pending = { side: 'buy', stage: 2, t: now };
        answer = { action: 'buy', pct: TOPUP_PCT };
      }
    } else if (
      closes.length < LAST_ENTRY_STEP &&
      200n * cl > 201n * (closes[closes.length - 1 - ENTER_N] as bigint) &&
      48n * cl > sumLast(closes, SMA_N)
    ) {
      st.pending = { side: 'buy', stage: 1, t: now };
      answer = { action: 'buy', pct: PROBE_PCT };
    }
  }
  closes.push(cl);
  return answer;
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8: a "\r" stays inside its line
 * (the replay never sends one), an empty line is a line, and a last line with no newline is
 * yielded too. Each is answered before the next is read on.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per line in, in lockstep.
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
