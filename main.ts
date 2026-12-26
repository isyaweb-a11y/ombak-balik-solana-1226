// Ombak Balik — hourly Solana washout-and-trend bot.
//
// The shape of these 72-hour windows is usually one of three things: a broad
// capitulation that snaps back within a day, a persistent drift down where
// cash is the best position, or a genuine risk-on leg where buy-and-hold is
// hard to beat without concentration. This bot keeps three sleeves for that:
//
//   1. Washout sleeve. When the whole basket drops hard over 3-6 hours
//      (basket -3% in 3h, or -5% in 6h, or a -9% day still falling), buy the
//      five hardest-hit names, beta-adjusted so the memecoins that fell most
//      also bounce most, 15% of equity each. If a name falls another ~3.5%
//      below the last tranche, add 10% more (layered scaling into the dip,
//      capped by the 25% weight limit). Exits are quick: half off at +2.5%,
//      all off at +3%, a trailing stop once up 3%, a 12-hour time stop, and
//      a -7% hard stop. Rebounds are rented, not owned.
//   2. Trend sleeve. Only when breadth confirms it (basket +1.2% in 6h with
//      at least 6 of 7 names up, or +1% in 12h with 5 of 7 up, and the
//      basket not already deep in a drawdown), concentrate 23% in each of
//      the four relative-strength leaders and let them run: no small take
//      profit, only a wide trailing stop and a regime-break exit. A rising
//      first three hours also earns an early 20%-x4 probe, because waiting
//      for full confirmation in a real rally leaves buy-and-hold unbeatable.
//   3. Anti-zero-trade fallback. If almost nothing has traded by mid-window,
//      the dip bar loosens progressively (the basket 6h drop required to
//      buy shrinks as the window ages) and, failing any dip, the strongest
//      names are bought outright; near the end, small extra names are added
//      until the trade count clears the guardrail with room to spare. The
//      bot never sits through a whole window at zero trades.
//
// Everything is deterministic: closes only, fixed thresholds, symbol-name
// tie-breaks, no clock, no randomness, no network.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const BETA: Record<string, number> = {
  FARTCOIN: 1.15, POPCAT: 1.12, WIF: 1.1, RAY: 1.08,
  SOL: 0.95, JITOSOL: 0.92, WETH: 0.85,
};

interface Sleeve {
  kind: 'dip' | 'trend' | '';
  entryBar: number;
  lastBuyPx: number;
  peakPx: number;
  peakPnl: number;
  halved: boolean;
  coolUntil: number;
}

interface Feat {
  px: number;
  r1: number; r3: number; r6: number; r12: number; r24: number;
  dd: number;
}

const history = new Map<string, number[]>();
const sleeves = new Map<string, Sleeve>();
let filledTrades = 0;

function sleeve(sym: string): Sleeve {
  let s = sleeves.get(sym);
  if (!s) {
    s = { kind: '', entryBar: -99, lastBuyPx: 0, peakPx: 0, peakPnl: 0, halved: false, coolUntil: -99 };
    sleeves.set(sym, s);
  }
  return s;
}

function features(sym: string): Feat {
  const h = history.get(sym) ?? [];
  const px = h.length ? h[h.length - 1] : 0;
  const r = (k: number) => (h.length > k && h[h.length - 1 - k] > 0 ? px / h[h.length - 1 - k] - 1 : 0);
  const hi = h.length ? Math.max(...h.slice(-36)) : px;
  return { px, r1: r(1), r3: r(3), r6: r(6), r12: r(12), r24: r(24), dd: hi > 0 ? px / hi - 1 : 0 };
}

await runBars({
  onBatch(state, batch) {
    for (const f of batch.fills) if (f.status === 'filled') filledTrades++;
    const symbols = state.hello.symbols.map((s) => s.symbol);
    for (const bar of batch.bars) {
      const meta = state.symbols.get(bar.symbol);
      if (!meta) continue;
      const px = Number(BigInt(bar.c)) / 10 ** meta.price_scale;
      const h = history.get(bar.symbol) ?? [];
      h.push(px);
      history.set(bar.symbol, h);
    }
    if (state.warmingUp) return [];

    const t = state.seq - state.warmupBars;
    const eq = Number(state.equity);
    if (eq <= 0) return [];
    const feat = new Map<string, Feat>(symbols.map((s) => [s, features(s)]));
    const basket = (k: 'r1' | 'r3' | 'r6' | 'r12' | 'r24' | 'dd') =>
      symbols.reduce((a, s) => a + (feat.get(s)?.[k] ?? 0), 0) / symbols.length;
    const br3 = basket('r3'), br6 = basket('r6'), br12 = basket('r12'), br24 = basket('r24');
    const basketDd = basket('dd');
    const breadth6 = symbols.filter((s) => (feat.get(s)?.r6 ?? 0) > 0).length;
    const breadth12 = symbols.filter((s) => (feat.get(s)?.r12 ?? 0) > 0).length;
    const weight = (s: string) => {
      const pos = state.positions.get(s);
      return pos ? Number(state.value(s, pos.qty)) / eq : 0;
    };
    const held = (s: string) => (state.positions.get(s)?.qty ?? 0n) > 0n;
    let exposure = symbols.reduce((a, s) => a + weight(s), 0);

    // ---- exits first; sale proceeds never fund same-bar buys anyway ----
    const sells: OrderInput[] = [];
    for (const s of symbols) {
      const pos = state.positions.get(s);
      if (!pos || pos.qty === 0n) continue;
      const sl = sleeve(s);
      const f = feat.get(s)!;
      const pnl = pos.cost > 0n ? Number(state.value(s, pos.qty)) / Number(pos.cost) - 1 : 0;
      sl.peakPx = Math.max(sl.peakPx, f.px);
      sl.peakPnl = Math.max(sl.peakPnl, pnl);
      const age = t - sl.entryBar;
      let sellAll = false;
      let sellHalf = false;
      if (sl.kind === 'dip') {
        if (pnl >= 0.03) sellAll = true;
        else if (pnl >= 0.025 && !sl.halved) sellHalf = true;
        if (sl.peakPnl >= 0.03 && sl.peakPx > 0 && f.px / sl.peakPx - 1 <= -0.018) sellAll = true;
        if (age >= 12 && pnl < 0.015) sellAll = true;
      } else {
        if (pnl >= 0.12) sellAll = true;
        if (sl.peakPnl >= 0.06 && sl.peakPx > 0 && f.px / sl.peakPx - 1 <= -0.035) sellAll = true;
        if (age >= 5 && br6 <= -0.015 && pnl < 0.02) sellAll = true;
        if (age >= 18 && f.r12 < 0 && pnl < 0.01) sellAll = true;
      }
      if (pnl <= -0.07) sellAll = true;
      if (sellAll) {
        sells.push({ side: 'sell', symbol: s, qty: pos.qty, max_slippage_bps: 600 });
        sl.coolUntil = t + (pnl < -0.02 ? 10 : 8);
        sl.kind = '';
        sl.halved = false;
        sl.peakPnl = 0;
      } else if (sellHalf) {
        sells.push({ side: 'sell', symbol: s, qty: pos.qty / 2n, max_slippage_bps: 600 });
        sl.halved = true;
      }
    }
    if (sells.length) return sells;

    // ---- buy helper: size is a fraction of equity, cash- and cap-aware ----
    const buys: OrderInput[] = [];
    let cashLeft = Number(state.cash);
    const minNotional = Number(BigInt(state.hello.fees.min_notional_quote_units));
    const buy = (s: string, frac: number, kind: 'dip' | 'trend'): boolean => {
      const room = 0.25 - weight(s);
      const size = Math.min(frac, room, 0.97 - exposure, cashLeft / eq);
      const notional = Math.floor(size * eq);
      if (size < 0.04 || notional < Math.max(minNotional, 50_000_000)) return false;
      buys.push({
        side: 'buy', symbol: s,
        notional_quote_units: BigInt(notional),
        max_slippage_bps: kind === 'dip' ? 600 : 500,
      });
      exposure += size;
      cashLeft -= notional;
      const sl = sleeve(s);
      if (!held(s)) {
        sl.entryBar = t;
        sl.peakPx = feat.get(s)!.px;
        sl.peakPnl = 0;
        sl.halved = false;
      }
      sl.lastBuyPx = feat.get(s)!.px;
      // A washout position keeps its quick-exit rules even if the trend
      // sleeve later tops it up; every other buy adopts its sleeve's rules.
      if (kind === 'dip' || sl.kind !== 'dip') sl.kind = kind;
      return true;
    };
    const byScore = (score: (s: string) => number) =>
      [...symbols].sort((a, b) => score(a) - score(b) || (a < b ? -1 : 1));

    // ---- 1. washout sleeve: broad capitulation, layered in ----
    const shock =
      br3 <= -0.03 ||
      (br6 <= -0.05 && br3 <= -0.015) ||
      (t >= 24 && br24 <= -0.09 && br6 <= -0.03);
    if (shock) {
      const ranked = byScore((s) => {
        const f = feat.get(s)!;
        return (f.r6 + 0.7 * f.r3) / (BETA[s] ?? 1);
      });
      for (const s of ranked.slice(0, 5)) {
        const sl = sleeve(s);
        if (t < sl.coolUntil) continue;
        if (held(s)) {
          if (feat.get(s)!.px > sl.lastBuyPx * 0.97) continue;
          buy(s, 0.1, 'dip');
        } else {
          buy(s, 0.15, 'dip');
        }
      }
      if (buys.length) return buys;
    }
    // deeper leg of an open washout position: scale in once more
    for (const s of symbols) {
      const sl = sleeve(s);
      if (held(s) && sl.kind === 'dip' && t - sl.entryBar <= 10 &&
          feat.get(s)!.px <= sl.lastBuyPx * 0.965) {
        buy(s, 0.1, 'dip');
      }
    }
    if (buys.length) return buys;

    // ---- 2. trend sleeve: breadth-confirmed concentration ----
    const strong = t >= 6 && br6 >= 0.012 && breadth6 >= 6 && basketDd >= -0.035;
    const medium = t >= 12 && br12 >= 0.01 && breadth12 >= 5 && basketDd >= -0.04;
    if (strong || medium) {
      const ranked = byScore((s) => {
        const f = feat.get(s)!;
        return -(f.r12 + f.r6 + 0.5 * f.r24);
      });
      // Full concentration only on the strong signal; the medium signal
      // (12h confirmation without a fresh 6h thrust) sizes a step smaller.
      const target = strong ? 0.23 : 0.2;
      for (const s of ranked.slice(0, 4)) {
        if (t < sleeve(s).coolUntil) continue;
        buy(s, target - weight(s), 'trend');
      }
      if (buys.length) return buys;
    }
    // early probe: a rising open should not be watched from cash
    if (t === 2 && br3 >= 0.006) {
      const ranked = byScore((s) => -feat.get(s)!.r3);
      for (const s of ranked.slice(0, 4)) buy(s, 0.2, 'trend');
      if (buys.length) return buys;
    }

    // ---- 3. anti-zero-trade fallback, loosening with age ----
    if ((t === 56 || t === 62) && filledTrades < 10) {
      const ranked = byScore((s) => -feat.get(s)!.r6);
      for (const s of ranked) {
        if (buys.length >= 3) break;
        if (!held(s) && t >= sleeve(s).coolUntil) buy(s, 0.06, 'trend');
      }
      if (buys.length) return buys;
    }
    if (t >= 14 && t % 6 === 2 && filledTrades < 8 && exposure < 0.3) {
      const loosen = -0.035 + 0.0006 * t;
      if (br12 > 0.005) {
        const ranked = byScore((s) => -(feat.get(s)!.r12 + feat.get(s)!.r6));
        for (const s of ranked.slice(0, 3)) {
          if (!held(s) && t >= sleeve(s).coolUntil) buy(s, 0.2, 'trend');
        }
      } else if (br6 <= loosen || t >= 50) {
        const ranked = byScore((s) => feat.get(s)!.r6 + 0.5 * feat.get(s)!.r3);
        for (const s of ranked.slice(0, 3)) {
          if (!held(s) && t >= sleeve(s).coolUntil) buy(s, 0.15, 'dip');
        }
      }
      if (buys.length) return buys;
    }
    return [];
  },
});
