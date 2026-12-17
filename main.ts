// Polar Night SOL hourly bot.
//
// Strategy, chosen on the dev window plus block-bootstrap 72h paths resampled
// from it (drift scenarios -2%/0/+2% per day): most active variants lost to
// buy-and-hold through cash drag in rising paths and through churn costs, so
// this bot stays fully invested and trades rarely.
//
//   - Bar 0 (first tradable bar): equal weight across every priced symbol,
//     the buy-and-hold starting point, spending 99.5% of cash.
//   - At tradable bar 12 and every 36 bars after: rank symbols by 12-bar
//     volatility-adjusted momentum (log return over the last 12 closes,
//     divided by hourly-return stdev times sqrt(12)). Target weights are a
//     35% equal-weight core (5% each of 7) plus the remaining 65% split over
//     the top 4 (16.25% each), so leaders sit at 21.25% and laggards at 5%,
//     inside the 25% weight cap with room for price drift.
//   - Between decisions the target is held: an order is sent only when a
//     position drifts more than 1.5% of equity from target. Sells go out
//     first; buys are limited to cash actually on hand (sale proceeds never
//     fund a buy in the same reply), so the buy leg of a rotation fills one
//     bar after the sell leg, and any rejected order is retried next bar
//     while the gap persists.
//   - max_slippage_bps 500: fills unless the next open gaps more than 5%
//     from the latest close, in which case the retry logic re-decides.
//
// That is at least 14 filled trades in a 72-bar window (7 initial buys plus
// the first rotation) and full exposure throughout, so drawdown tracks the
// universe rather than a concentrated bet.

import { runBars, type BuyInput, type OrderInput, type SellInput } from './vendor/makefun-bars.ts';

const FIRST_PICK = 12;
const PICK_EVERY = 36;
const LOOKBACK = 12;
const PICKS = 4;
const CORE = 0.35;
const BAND = 0.015;
const SPEND = 0.995;
const MAX_SLIPPAGE_BPS = 500;

// Close history per symbol as log prices (scale cancels in returns).
const history = new Map<string, number[]>();
let target: Map<string, number> | null = null;
let started = false;

function logClose(close: string, priceScale: number): number {
  return Math.log(Number(BigInt(close))) - priceScale * Math.LN10;
}

// Volatility-adjusted momentum over the last LOOKBACK bars; null until the
// symbol has LOOKBACK + 1 closes. A flat series scores 0, never NaN.
function momentumZ(logs: number[]): number | null {
  const n = logs.length;
  if (n < LOOKBACK + 1) return null;
  const seg = logs.slice(n - LOOKBACK - 1);
  const rets: number[] = [];
  for (let i = 1; i < seg.length; i++) rets.push(seg[i]! - seg[i - 1]!);
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) * (b - mean), 0) / rets.length;
  const stdev = Math.sqrt(variance);
  if (!(stdev > 1e-12)) return 0;
  return (seg[seg.length - 1]! - seg[0]!) / (stdev * Math.sqrt(LOOKBACK));
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      const info = state.symbols.get(bar.symbol);
      if (!info) continue;
      const logs = history.get(bar.symbol) ?? [];
      logs.push(logClose(bar.c, info.price_scale));
      history.set(bar.symbol, logs);
    }
    if (state.warmingUp) return [];

    const priced = state.hello.symbols
      .map((s) => s.symbol)
      .filter((symbol) => state.close(symbol) !== null)
      .sort();
    if (priced.length === 0) return [];

    const tradeSeq = state.seq - state.warmupBars;
    const decisionDue =
      !started || (tradeSeq >= FIRST_PICK && (tradeSeq - FIRST_PICK) % PICK_EVERY === 0);

    if (decisionDue) {
      const scored = priced
        .map((symbol) => ({ symbol, z: momentumZ(history.get(symbol) ?? []) }))
        .filter((x): x is { symbol: string; z: number } => x.z !== null);
      target = new Map<string, number>();
      if (!started || scored.length < PICKS) {
        // Opening book (or too little history to rank): equal weight.
        for (const symbol of priced) target.set(symbol, SPEND / priced.length);
      } else {
        const ranked = [...scored].sort(
          (a, b) => b.z - a.z || (a.symbol < b.symbol ? -1 : 1),
        );
        const leaders = new Set(ranked.slice(0, PICKS).map((x) => x.symbol));
        for (const symbol of priced) {
          const coreShare = (CORE * SPEND) / priced.length;
          const tilt = leaders.has(symbol) ? ((1 - CORE) * SPEND) / PICKS : 0;
          target.set(symbol, coreShare + tilt);
        }
      }
      started = true;
    }
    if (!target) return [];

    const equity = Number(state.equity);
    if (!(equity > 0)) return [];
    const minNotional = Number(state.hello.fees.min_notional_quote_units);
    const orders: OrderInput[] = [];

    // Sell leg: trim anything more than BAND of equity above target.
    for (const symbol of priced) {
      const heldQty = state.positions.get(symbol)?.qty ?? 0n;
      if (heldQty === 0n) continue;
      const heldValue = Number(state.value(symbol, heldQty));
      const excess = heldValue - (target.get(symbol) ?? 0) * equity;
      if (excess <= BAND * equity) continue;
      const sellValue = Math.min(excess, heldValue);
      if (sellValue < minNotional) continue;
      // Convert value back to quantity at the latest close, never more than held.
      const qty = (heldQty * BigInt(Math.floor(sellValue))) / BigInt(Math.max(1, Math.floor(heldValue)));
      if (qty === 0n) continue;
      const order: SellInput = {
        side: 'sell',
        symbol,
        qty: qty > heldQty ? heldQty : qty,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      };
      orders.push(order);
    }

    // Buy leg: fill gaps above BAND, sharing only the cash on hand. Whatever
    // cash cannot cover this bar is retried on the next, after sells settle.
    const gaps: { symbol: string; gap: number }[] = [];
    for (const symbol of priced) {
      const heldQty = state.positions.get(symbol)?.qty ?? 0n;
      const heldValue = Number(state.value(symbol, heldQty));
      const gap = (target.get(symbol) ?? 0) * equity - heldValue;
      if (gap > BAND * equity) gaps.push({ symbol, gap });
    }
    const totalGap = gaps.reduce((a, g) => a + g.gap, 0);
    let cashLeft = Number(state.cash);
    const budget = Math.min(cashLeft, totalGap);
    for (const { symbol, gap } of gaps) {
      if (cashLeft < minNotional) break;
      const share = totalGap > 0 ? (gap / totalGap) * budget : 0;
      const room = Number(state.weightRoom(symbol));
      const spend = Math.floor(Math.min(share, room, cashLeft));
      if (spend < minNotional) continue;
      const order: BuyInput = {
        side: 'buy',
        symbol,
        notional_quote_units: BigInt(spend),
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      };
      orders.push(order);
      cashLeft -= spend;
    }

    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
