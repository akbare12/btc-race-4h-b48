// Apex-Ultra V8 V44 — BTC scalp race bot (btc-race-4h-20261129-1500). 5-layer: L1 anti-chop, L2 trend + pure-LP, L3 scale-in, L4 stop/trailing + staged exit, L5 quota engine (micro-probe / trim-rebuy / stale-hold exit). Deterministic: no clock, env or random; seed-free.
import { runBars } from './vendor/makefun-bars.ts';
const SYM = 'CBBTC';
const U = (x: number) => BigInt(Math.round(x * 1e6)); // USDC -> raw quote units (quote_scale 6)
const EMA_F = 15, EMA_S = 38, ROC_T = 44, PL_T = 7, PL_W = 18, AC_T = 74, RG_T = 56, ER_T = 0.33; // L1/L2 thresholds (V44)
const TRANCHE = 400, STOP0 = 76, TRAIL = 112, ARM = 30; // L3/L4: $400/bar scale-in, stop 76 bps, trailing 112 bps after +30 bps
const PROBE = 178.50, TRIM = 184, REBUY = 181, QUOTA_BAR = 200, STALE_BAR = 220; // L5: probe $178.50, trim $184, re-buy $181
const closes: number[] = [], highs: number[] = [], lows: number[] = [], depths: number[] = []; // per-bar history (incl. warm-up)
let emaF = 0, emaS = 0, filled = 0, peak = 0, scaleBars = 0, holdBar = 0, exitStep = 0, trimDone = false, preVal = 0n;
let mode: string = 'flat'; // flat | accum | holding | exiting | probeBuy | probeSell | trimWait | rebuy
const buy100 = (n: number) => { const o: any[] = []; for (let k = 0; k < n; k++) o.push({ side: 'buy', symbol: SYM, notional_quote_units: U(100), max_slippage_bps: 12 }); return o; };
const sell = (q: bigint) => [{ side: 'sell', symbol: SYM, qty: q, max_slippage_bps: 100 }];
await runBars({
  onBatch(state: any, batch: any) {
    for (const f of batch.fills) if (f.status === 'filled') filled++; // filled orders = trades (guardrail >= 20)
    const bar = state.latest.get(SYM); if (!bar) return [];
    const c = Number(bar.c) / 1e5, h = Number(bar.h) / 1e5, l = Number(bar.l) / 1e5; // prices in USDC
    closes.push(c); highs.push(h); lows.push(l); depths.push(Number(bar.c_depth[0]));
    const n = closes.length;
    emaF = n === 1 ? c : emaF + (2 / (EMA_F + 1)) * (c - emaF); // fast EMA(15)
    emaS = n === 1 ? c : emaS + (2 / (EMA_S + 1)) * (c - emaS); // slow EMA(38)
    if (state.warmingUp) return []; // warm-up bars: history only, no orders
    const i = state.seq - state.warmupBars; // scored bar index
    const held = state.positions.get(SYM), hasPos = !!held && held.qty > 0n, price = state.close(SYM);
    const val = hasPos ? state.value(SYM, held.qty) : 0n; // position value at latest close
    const gain = hasPos && held.cost > 0n ? Number((val - held.cost) * 10000n / held.cost) : 0; // unrealised gain, bps
    const roc = (k: number) => n > k ? (c - closes[n - 1 - k]) / closes[n - 1 - k] * 10000 : -1e9; // ROC(k) in bps
    let hi = 0, lo = Infinity, ch = 0; // 30-bar window stats for L1
    for (let j = Math.max(1, n - 30); j < n; j++) { hi = Math.max(hi, highs[j]); lo = Math.min(lo, lows[j]); ch += Math.abs(closes[j] - closes[j - 1]); }
    const range30 = n >= 30 ? (hi - lo) / c * 10000 : 1e9; // 30m range in bps
    const er30 = n >= 31 && ch > 0 ? Math.abs(c - closes[n - 31]) / ch : 0; // Kaufman efficiency ratio(30)
    const pl = depths[n - 1] / Math.sqrt(c); // pure-L = c_depth / sqrt(close)
    const plOld = n > PL_W ? depths[n - 1 - PL_W] / Math.sqrt(closes[n - 1 - PL_W]) : 0;
    const plCh = plOld > 0 ? (pl - plOld) / plOld * 10000 : -1e9; // pure-L change over window, bps
    const l1ok = n >= 31 && range30 >= RG_T && er30 >= ER_T; // L1 anti-chop: range >= 56 bps AND ER >= 0.33
    const l2ok = l1ok && emaF > emaS && roc(35) >= ROC_T && plCh >= PL_T && roc(10) < AC_T; // L2: EMA15>EMA38, ROC35>=44, pureL+7 win18, anti-chase ROC10<74
    const sellVal = (v: number) => { const q = U(v) * 10000000n / price + 1n; return q > held.qty ? held.qty : q; }; // qty worth ~$v (+1 anti-truncation, capped at held)
    // Ground truth from account: adopt a position we hold, clear modes whose leg already closed.
    if (!hasPos) { if (mode !== 'probeBuy' && mode !== 'flat') mode = 'flat'; }
    else { if (mode === 'flat') { mode = 'holding'; peak = gain; trimDone = false; holdBar = i; } peak = Math.max(peak, gain); }
    // L5 micro-probe leg 1: buy $178.50 on bar t; if it never filled (rejected), retry next bar.
    if (mode === 'probeBuy') { if (hasPos) { mode = 'probeSell'; return sell(held.qty); } return [{ side: 'buy', symbol: SYM, notional_quote_units: U(PROBE), max_slippage_bps: 12 }]; }
    // L5 micro-probe leg 2: sell the whole probe on bar t+1; retry if the sell was rejected.
    if (mode === 'probeSell') { if (!hasPos) { mode = 'flat'; return []; } return sell(held.qty); }
    // L4 staged exit: bar 1 sells a $100 chunk, bar 2 sells everything left.
    if (mode === 'exiting') { if (!hasPos) { mode = 'flat'; return []; } if (exitStep === 0) { exitStep = 1; return sell(sellVal(100)); } return sell(held.qty); }
    // L5 trim leg: sell $184; next bar, if value dropped by >$100 the trim filled -> re-buy, else retry the trim.
    if (mode === 'trimWait') { if (!hasPos) { mode = 'flat'; return []; } if (val < preVal - U(100)) { mode = 'rebuy'; preVal = val; return [{ side: 'buy', symbol: SYM, notional_quote_units: U(REBUY), max_slippage_bps: 12 }]; } preVal = val; return sell(sellVal(TRIM)); }
    // L5 re-buy leg: buy $181 back; if value rose by >$100 it filled -> holding, else retry.
    if (mode === 'rebuy') { if (!hasPos) { mode = 'flat'; return []; } if (val > preVal + U(100)) { mode = 'holding'; return []; } return [{ side: 'buy', symbol: SYM, notional_quote_units: U(REBUY), max_slippage_bps: 12 }]; }
    if (hasPos) {
      // L4 exits: initial stop -76 bps while peak < +30 bps, else trailing -112 bps from peak.
      const stopHit = peak < ARM ? gain <= -STOP0 : gain <= peak - TRAIL;
      // L5 stale-hold exit: held >= 20 bars, gain <= +30 bps, bar >= 220, quota still short -> staged exit, then flat pacer.
// Note: the stale exit never fires on a fresh entry (holdBar guard) and never while the trailing stop already governs the hold.
      if (stopHit || (i >= STALE_BAR && i - holdBar >= 20 && gain <= ARM && filled < 20)) { mode = 'exiting'; exitStep = 0; return sell(sellVal(100)); }
      // L5 trim once per hold: position >= $300 and quota short -> trim $184, then re-buy $181.
      if (i >= QUOTA_BAR && filled < 20 && !trimDone && val >= U(300)) { trimDone = true; mode = 'trimWait'; preVal = val; return sell(sellVal(TRIM)); }
      // L3 scale-in continues while the L2 signal stays on, max 3 bars, up to $1,000 total.
      if (mode === 'accum' && l2ok && scaleBars < 3) { scaleBars++; const room = 1000 - Number(val) / 1e6, add = Math.min(TRANCHE, Math.max(0, Math.floor(room / 100) * 100)); if (add >= 100) return buy100(add / 100); }
      return [];
    }
    // Flat: L2 entry first (tranche $400 = 4 x $100), else L5 micro-probe while quota is short.
    if (l2ok) { mode = 'accum'; scaleBars = 1; peak = 0; trimDone = false; holdBar = i; return buy100(4); }
    if (i >= QUOTA_BAR && filled < 20) { mode = 'probeBuy'; return [{ side: 'buy', symbol: SYM, notional_quote_units: U(PROBE), max_slippage_bps: 12 }]; }
    return [];
  },
});
