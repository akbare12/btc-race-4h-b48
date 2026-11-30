# Apex-Ultra V8 V44 — BTC scalp race bot (btc-race-4h-20261129-1500)

A deterministic 5-layer BTC scalp bot for the make.fun BTC race (4h, 1-minute bars, CBBTC/USDC).

## Strategy

- **L1 Anti-Chop** — no entry while the 30-minute range is under 56 bps or the Kaufman efficiency ratio (30) is under 0.33.
- **L2 Trend + Pure-LP** — entry only when EMA(15) > EMA(38), ROC(35) ≥ 44 bps, pure-L (`c_depth / sqrt(close)`) is up ≥ 7 bps over 18 bars, and ROC(10) < 74 bps (anti-chase).
- **L3 Scale-in** — $400 per bar as 4 × $100 buys, at most 3 bars, up to $1,000 total; buys use `max_slippage_bps = 12` as a gap shield.
- **L4 Stops** — initial stop −76 bps; once profit reaches +30 bps a trailing stop of 112 bps from the peak takes over; exits are staged over 2 bars ($100 chunk, then the rest). Sells use `max_slippage_bps = 100`.
- **L5 Quota Engine** — from scored bar 200, while filled trades are under 20: flat → micro-probe $178.50 (buy bar t, sell bar t+1); a winning hold (position ≥ $300) trims $184 then re-buys $181; a stale losing/small hold (bar ≥ 220, held ≥ 20 bars, gain ≤ +30 bps) exits staged, then the flat pacer resumes. Rejected probe/trim legs are retried on the next bar.

## V44 parameters

EMA 15/38 · ROC 44 · pureL +7 (win 18) · anti-chase 74 · range 56 · ER 0.33 · tranche $400 · stop 76/112 · probe $178.50 · trim $184 / re-buy $181

Account: trial b48 · wallet `GM8moff2MvQPZWPDLVcJVUs5kczrXt8tovdLt3i98aUP` · anchor round 34400061.

## Run

Node 22, standard library only. The bot speaks `agent-fun/bars-replay/v1` over NDJSON stdin/stdout via `vendor/makefun-bars.ts` (copied byte-for-byte from the competition kit SDK). It never reads the clock, the environment, or randomness, so repeated runs reproduce the same action log.
