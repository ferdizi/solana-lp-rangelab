# RangeLab — Solana LP Position Planner

Compare **Raydium / Orca / Meteora** liquidity pools for the same pair on Solana and estimate
**fee income vs impermanent loss (IL)** before you commit capital — with every assumption shown
next to the results, conservative and upper-bound figures side by side, and plain-language risk flags.

Built for the **Superteam × CoinGecko Long Tail hackathon** (Trading & Financial Markets track).
Market data by [CoinGecko](https://www.coingecko.com).

![RangeLab desktop](screenshots/rangelab-desktop.png)

## What it does

- **Pool comparison** for a pair (presets SOL/USDC, SOL/BONK, or paste any two Solana mints):
  liquidity, 24h volume, volume/liquidity ratio, fee tier (with provenance), baseline APR,
  concentration-adjusted APR (labelled upper bound), estimated fees over your horizon,
  net vs HODL at +25%, and break-even days against a ±25% move.
- **Position inputs**: capital (USD), range width (±2%…full range), horizon days.
- **Assumptions you control**: future volume as % of last 24h, expected time-in-range,
  concentration credit on/off. Every number recomputes live.
- **Scenario table + IL curve**: net vs HODL at −50/−25/−10/0/+10/+25/+50/+100% price moves,
  with LP value and HODL value in dollars, not just percentages.
- **Backtest-lite on real history**: enter at the first daily close 7/30 days ago, hold the same
  range, collect fees from each day's real pool volume (CoinGecko OHLCV), compare LP vs HODL.
  Includes a 30-day daily-volume chart so you can see whether the last 24h flatters the APR.
- **Risk flags**: hot volume/liquidity, thin liquidity, implausible APR, assumed fee tier,
  narrow range — surfaced on the pool you are inspecting, not buried in a disclaimer.

## Run it (judges: 30 seconds, no build, no install)

Zero dependencies. Vanilla HTML/CSS/JS, inline SVG charts, no CDN.

```bash
git clone <this-repo>
cd solana-lp-rangelab
python3 -m http.server 8000
# open http://localhost:8000
```

It starts in **Snapshot mode**: real CoinGecko data captured at the timestamp shown in the header
(`data/snapshot.json`, SOL/USDC + SOL/BONK pools across the three DEXes with 30d daily OHLCV),
clearly labelled as not live. No key needed to evaluate the tool.

Tests (Node ≥ 18, still zero dependencies):

```bash
node --test        # 17 tests: IL known values, CL maths, fee parsing, APR, break-even, backtest
```

## Data modes

| Mode | How | Key handling |
|---|---|---|
| **Snapshot** (default) | `data/snapshot.json`, fetched with `scripts/make-snapshot.py` | No key in the repo, ever |
| **Live · proxy** | `GET {PROXY_BASE}/cg/<coingecko-path>` | Key stays server-side on the proxy |
| **Live · own key** | Direct to `pro-api.coingecko.com` with `x-cg-pro-api-key` | Your key, your browser's `localStorage` only |

Configure the proxy via `js/config.js` (`PROXY_BASE`), a `?proxy=https://…` URL parameter, or the
UI field. See `.env.example`. **Never** put a CoinGecko key in `js/config.js` or any client bundle —
that is exactly what proxy mode exists to avoid.

## How CoinGecko API is used

All market data comes from the CoinGecko onchain (GeckoTerminal) API:

- `GET onchain/networks/solana/tokens/{mint}/pools?page=N` — discover pools for a pair across
  DEXes (paged, filtered to exact mint-pair matches on `raydium`, `raydium-clmm`, `orca`,
  `meteora`, `meteora-damm-v2`). Provides reserve (liquidity) in USD, volume windows (m5…h24),
  prices, transaction counts, pool creation time.
- `GET onchain/networks/solana/pools/{pool}/ohlcv/day?aggregate=1&limit=31` — 30 days of daily
  candles **with USD volume in each candle**, powering the backtest and volume chart.
- `GET onchain/search/pools?query=SOL%20USDC&network=solana` — used by the snapshot builder to
  surface additional pools (including ones whose name embeds the fee tier).

Known API gaps, handled explicitly rather than papered over:

- **`pool_fee_percentage` is null** on every Solana pool we tested. Fee tier resolution order:
  user-edited value → API value if present → tier embedded in the pool name
  (e.g. `SOL / USDC 0.01%`, `Bonk / SOL 0.25%`) → a **labelled assumed DEX default**
  (Raydium AMM 0.25%, Raydium CLMM 0.05%, Orca 0.05%, Meteora 0.10%). Every row shows which
  source was used and the fee is editable, because the estimate scales linearly with it.
- **Reserve is USD-total only** (no per-side token amounts, no active in-range liquidity),
  and there is **no historical reserve series**. Both shape the methodology below.
- CoinGecko attribution is shown wherever data is displayed (header status, each panel, footer).

## How Solana is used

RangeLab is a planning tool for Solana DEX liquidity provision: it compares real Raydium
(AMM + CLMM), Orca (Whirlpools) and Meteora (DLMM/DAMM) pools by their onchain pool addresses
(each detail view links to Solscan), models concentrated-liquidity ranges the way those
protocols implement them, and works for any SPL token pair by mint address. It deliberately
does **not** connect a wallet or execute transactions — the decision it supports is
"which pool, what range, what size, and is the fee income actually compensation for the IL risk?"
before any signing happens.

## Methodology & assumptions (the important part)

Full version is rendered in the app's Methodology panel; summary:

- **Baseline APR** = `volume24h × fee × 365 ÷ liquidity`. Conservative anchor: TVL pro-rata,
  as in a full-range AMM. Assumes yesterday's volume repeats daily — haircut it with the slider
  and compare 24h volume against the 30-day average chart.
- **Daily fees** = `volume24h × volumeFactor × fee × capital÷(liquidity+capital)
  × concentration × timeInRange`.
- **Concentration factor** = `1 ÷ (1 − 1/√(1+width))` (9.5× at ±25%, 21.5× at ±10%) is the
  liquidity-density gain versus a hypothetical full-range pool. Real CL pools are already
  concentrated and CoinGecko reports total reserve, not active liquidity, so adjusted APR/fees
  are an **upper bound, not an expectation**. The conservative figure (no concentration credit)
  is always shown next to it, in the table, scenarios and backtest.
- **IL**: full range `IL(r) = 2√r/(1+r) − 1` (price doubles → −5.72%, verified in tests).
  Concentrated positions use Uniswap-v3-style position maths with range
  `[entry÷(1+w), entry×(1+w)]`; outside the range the position is single-asset and stops
  earning fees while IL vs HODL keeps growing.
- **Break-even days** = `|IL $ at stated move| ÷ daily fees`.
- **Backtest-lite**: enter at first close, hold range, **no rebalancing**, fees on in-range
  daily closes using each day's real volume, fees held as cash. Today's liquidity stands in
  for historical liquidity (no such series exists). Daily closes hide intraday range exits.
- **Not modelled**: gas, entry/exit slippage and own price impact, incentive emissions,
  Meteora dynamic-fee surges, protocol fee cuts, wash-trading volume quality (flagged via
  Vol/Liq instead), smart-contract/oracle/depeg risk.

If an APR on this page looks too good, the page itself tells you why it might be lying:
check the fee-tier source tag, the Vol/Liq ratio, and the 30-day volume chart first.

## Project layout

```
index.html            page shell
css/styles.css        dark trading-tool theme, no framework
js/lp-math.js         pure LP maths (browser + Node, unit-tested)
js/app.js             data modes, rendering, inline SVG charts
js/config.js          PROXY_BASE deployment config (no secrets)
data/snapshot.json    labelled real-data fallback (see fetched_at inside)
scripts/make-snapshot.py  rebuild the snapshot from the live API
test/lp-math.test.js  node --test suite
screenshots/          desktop + mobile captures
```

## Screenshots

Desktop (snapshot mode, SOL/USDC): see top of this README.
Mobile: ![RangeLab mobile](screenshots/rangelab-mobile.png)

TODO: short demo GIF/video for the submission (recorded separately).

## Disclaimer

Estimates, not financial advice. LP positions can lose money versus holding, especially in
trending markets and thin pools. Verify fee tiers and pool parameters on the DEX itself
before committing capital.

Market data by [CoinGecko](https://www.coingecko.com). MIT licensed.
