/*
 * RangeLab LP math — pure functions, no dependencies.
 * Works in the browser (window.LPMath) and in Node (module.exports) for tests.
 *
 * Conventions
 * -----------
 * r        = price ratio P / P0 (price of the volatile/base asset in quote terms,
 *            relative to entry). r = 2 means price doubled, r = 0.5 means halved.
 * width w  = range half-width as a fraction, applied multiplicatively:
 *            range = [P0 / (1 + w), P0 * (1 + w)]  (symmetric in log space).
 *            w >= 1 is treated as a full-range (constant-product) position.
 * fee      = pool fee tier as a fraction (0.0005 = 0.05%).
 * All money values are USD. APRs are simple (non-compounded) annualised rates.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LPMath = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ------------------------------------------------------------------ fees */

  // Assumed fee tiers used ONLY when CoinGecko gives no fee for a pool
  // (pool_fee_percentage is null on every Solana pool we tested, and only
  // some pool names embed the tier). These are labelled "assumed" in the UI
  // and every row is user-editable. They are deliberately mid-tier values:
  //   raydium AMM pools classically charge 0.25%
  //   raydium CLMM / orca Whirlpools common mid tier is 0.05%
  //   meteora DLMM uses a dynamic fee; 0.10% is a stated placeholder
  var DEX_FEE_DEFAULTS = {
    'raydium': 0.0025,
    'raydium-clmm': 0.0005,
    'orca': 0.0005,
    'meteora': 0.0010,
    'meteora-damm-v2': 0.0025,
    'meteora-dbc': 0.0025
  };
  var FALLBACK_FEE = 0.0025;

  var DEX_FAMILIES = {
    'raydium': 'Raydium',
    'raydium-clmm': 'Raydium',
    'raydium-launchlab': 'Raydium',
    'orca': 'Orca',
    'meteora': 'Meteora',
    'meteora-damm-v2': 'Meteora',
    'meteora-dbc': 'Meteora'
  };

  function dexFamily(dexId) {
    return DEX_FAMILIES[dexId] || null;
  }

  // "SOL / USDC 0.01%" -> 0.0001 ; "Bonk / SOL 0.25%" -> 0.0025 ; no % -> null.
  // Rejects implausible values (> 10% or <= 0) so a token symbol containing a
  // stray percent cannot silently become a fee tier.
  function parseFeeFromName(name) {
    if (!name || typeof name !== 'string') return null;
    var matches = name.match(/(\d+(?:\.\d+)?)\s*%/g);
    if (!matches) return null;
    var last = matches[matches.length - 1];
    var pct = parseFloat(last);
    if (!isFinite(pct) || pct <= 0 || pct > 10) return null;
    return pct / 100;
  }

  // Resolve a pool's fee tier with provenance. Priority:
  // user override > API pool_fee_percentage > fee embedded in name > DEX default.
  function feeTierForPool(pool, userOverride) {
    if (userOverride != null && isFinite(userOverride) && userOverride > 0) {
      return { fee: userOverride, source: 'user' };
    }
    if (pool && pool.pool_fee_percentage != null) {
      var api = Number(pool.pool_fee_percentage);
      if (isFinite(api) && api > 0) return { fee: api / 100, source: 'api' };
    }
    var fromName = parseFeeFromName(pool && pool.name);
    if (fromName != null) return { fee: fromName, source: 'name' };
    var def = DEX_FEE_DEFAULTS[pool && pool.dex];
    if (def != null) return { fee: def, source: 'assumed-default' };
    return { fee: FALLBACK_FEE, source: 'assumed-default' };
  }

  /* ------------------------------------------------- impermanent loss (CP) */

  // Constant-product (full range) IL vs HODL, as a fraction (<= 0).
  // IL(r) = 2*sqrt(r)/(1+r) - 1.  r=2 or r=0.5 -> -5.72%.
  function impermanentLoss(r) {
    if (!(r > 0)) return NaN;
    return (2 * Math.sqrt(r)) / (1 + r) - 1;
  }

  /* ------------------------------------------- concentrated liquidity (CL) */

  function isFullRange(width) {
    return !(width > 0) || width >= 1;
  }

  // Range bounds as price ratios relative to entry price.
  function rangeBounds(width) {
    if (isFullRange(width)) return { a: 0, b: Infinity };
    return { a: 1 / (1 + width), b: 1 + width };
  }

  // D = V0 / L for a CL position entered at P0=1 (normalised):
  // D = 2 - 1/sqrt(b) - sqrt(a) = 2 - 2/sqrt(1+w) for our symmetric range.
  function clDenominator(width) {
    var bounds = rangeBounds(width);
    return 2 - 1 / Math.sqrt(bounds.b) - Math.sqrt(bounds.a);
  }

  // Liquidity-density multiplier of a concentrated position vs putting the
  // same capital in full range:  conc = 1 / (1 - 1/sqrt(1+w)).
  // w=10% -> ~21.5x, w=25% -> ~9.5x, w=50% -> ~5.45x, full range -> 1x.
  // NOTE: this compares against a hypothetical full-range pool. A real CL
  // pool's TVL is already concentrated, so applying this to a TVL-based APR
  // gives an UPPER BOUND, not an expectation. The UI labels it as such.
  function concentrationFactor(width) {
    if (isFullRange(width)) return 1;
    return 1 / (1 - 1 / Math.sqrt(1 + width));
  }

  // Value of the LP position at price ratio r, divided by entry capital V0.
  // Fees excluded. Standard Uniswap-v3-style position maths.
  function lpValueRatio(r, width) {
    if (!(r > 0)) return NaN;
    if (isFullRange(width)) return Math.sqrt(r);
    var bounds = rangeBounds(width);
    var a = bounds.a, b = bounds.b, D = clDenominator(width);
    var v; // V / L
    if (r <= a) v = r * (1 / Math.sqrt(a) - 1 / Math.sqrt(b));       // all base asset
    else if (r >= b) v = Math.sqrt(b) - Math.sqrt(a);               // all quote asset
    else v = 2 * Math.sqrt(r) - r / Math.sqrt(b) - Math.sqrt(a);    // in range
    return v / D;
  }

  // Value of simply holding the entry token mix, divided by entry capital V0.
  // Entry mix for a CL position is NOT 50/50 in general; with our symmetric
  // log range entered at centre it is 50/50 by value. For full range, 50/50.
  function hodlValueRatio(r, width) {
    if (!(r > 0)) return NaN;
    if (isFullRange(width)) return (r + 1) / 2;
    var bounds = rangeBounds(width);
    var a = bounds.a, b = bounds.b, D = clDenominator(width);
    var x0 = 1 - 1 / Math.sqrt(b);   // base amount per unit L at entry
    var y0 = 1 - Math.sqrt(a);       // quote amount per unit L at entry
    return (r * x0 + y0) / D;
  }

  // IL of a (possibly concentrated) position vs HODL of the same entry mix.
  function positionIL(r, width) {
    var h = hodlValueRatio(r, width);
    if (!(h > 0)) return NaN;
    return lpValueRatio(r, width) / h - 1;
  }

  // IL in USD on `capital` at price ratio r: capital * (lpRatio - hodlRatio).
  // This is the dollar shortfall vs HODL before fees (negative or zero).
  function ilUsd(capital, r, width) {
    return capital * (lpValueRatio(r, width) - hodlValueRatio(r, width));
  }

  function inRange(r, width) {
    if (isFullRange(width)) return true;
    var bounds = rangeBounds(width);
    return r > bounds.a && r < bounds.b;
  }

  /* ------------------------------------------------------------ fee income */

  // Baseline (full-range, TVL pro-rata) fee APR:
  //   APR = volume24h * fee * 365 / liquidity
  // Assumes the last 24h of volume repeats every day for a year. It will not;
  // the UI exposes a volume haircut and labels this clearly.
  function feeAprBaseline(volume24h, fee, liquidity) {
    if (!(liquidity > 0) || !(volume24h >= 0) || !(fee >= 0)) return NaN;
    return (volume24h * fee * 365) / liquidity;
  }

  // Your estimated daily fee income in USD.
  //   dailyFees = volume24h * volumeFactor * fee
  //               * capital / (liquidity + capital)      <- your TVL share
  //               * concentrationFactor(width)           <- upper-bound adj.
  //               * timeInRange                          <- 0..1
  // The concentration term is an upper bound (see concentrationFactor note);
  // pass width >= 1 (full range) or concentration=1 for the conservative case.
  function dailyFeeIncome(opts) {
    var volume24h = opts.volume24h, fee = opts.fee, liquidity = opts.liquidity;
    var capital = opts.capital;
    var volumeFactor = opts.volumeFactor == null ? 1 : opts.volumeFactor;
    var timeInRange = opts.timeInRange == null ? 1 : opts.timeInRange;
    var conc = opts.concentration == null
      ? concentrationFactor(opts.width)
      : opts.concentration;
    if (!(liquidity > 0) || !(capital > 0)) return NaN;
    var share = capital / (liquidity + capital);
    return volume24h * volumeFactor * fee * share * conc * timeInRange;
  }

  function feeAprAdjusted(opts) {
    // Annualised return on your capital implied by dailyFeeIncome.
    if (!(opts.capital > 0)) return NaN;
    return (dailyFeeIncome(opts) * 365) / opts.capital;
  }

  // Days of fee income needed to offset the IL dollar loss at price ratio r.
  // Returns Infinity when fees are zero/negative, 0 when there is no IL.
  function breakEvenDays(capital, r, width, dailyFees) {
    var loss = -ilUsd(capital, r, width);
    if (!(loss > 0)) return 0;
    if (!(dailyFees > 0)) return Infinity;
    return loss / dailyFees;
  }

  /* -------------------------------------------------------------- scenarios */

  var SCENARIO_MOVES = [-0.5, -0.25, -0.1, 0, 0.1, 0.25, 0.5, 1.0];

  // Net outcome vs HODL over `horizonDays` for each price move, for one pool.
  // Fees are assumed earned at the estimated daily rate for the whole horizon
  // (scaled by timeInRange inside dailyFeeIncome) regardless of the end price;
  // a position that exits its range early earns less — see README caveats.
  function scenarioTable(opts) {
    var daily = dailyFeeIncome(opts);
    var fees = daily * opts.horizonDays;
    return SCENARIO_MOVES.map(function (move) {
      var r = 1 + move;
      var il = ilUsd(opts.capital, r, opts.width);
      return {
        move: move,
        r: r,
        ilPct: positionIL(r, opts.width),
        ilUsd: il,
        feesUsd: fees,
        netVsHodlUsd: fees + il,
        lpValueUsd: opts.capital * lpValueRatio(r, opts.width) + fees,
        hodlValueUsd: opts.capital * hodlValueRatio(r, opts.width),
        inRangeAtEnd: inRange(r, opts.width),
        breakEvenDays: breakEvenDays(opts.capital, r, opts.width, daily)
      };
    });
  }

  /* -------------------------------------------------------------- backtest */

  // Backtest-lite over real daily OHLCV candles (oldest first):
  //   candles: [{ ts, open, high, low, close, volumeUsd }]
  // Simulates entering `capital` at the first candle close, holding the same
  // range (NO rebalancing), collecting fees each day the close is in range:
  //   fees_day = volume_day * fee * capital/(liquidityNow + capital)
  //              * concentrationFactor(width)
  // Historical liquidity is not available from CoinGecko, so today's reserve
  // is used for every past day (stated in UI). Fees are held as cash, not
  // compounded. `days` limits to the most recent N candles.
  function backtest(candles, opts) {
    var days = opts.days || 30;
    // `days` intervals need days+1 candles (entry close + one per day).
    var slice = candles.slice(-(days + 1));
    if (slice.length < 2) return null;
    var p0 = slice[0].close;
    if (!(p0 > 0)) return null;
    var conc = opts.concentration == null ? concentrationFactor(opts.width) : opts.concentration;
    var share = opts.capital / (opts.liquidity + opts.capital);
    var cumFees = 0, daysInRange = 0;
    var series = slice.map(function (c, i) {
      var r = c.close / p0;
      var inside = inRange(r, opts.width);
      // Day 0 is entry: no fees yet. Fees for day i use day i volume and
      // require the day's close to be inside the range (daily granularity).
      if (i > 0 && inside) {
        cumFees += (c.volumeUsd || 0) * opts.fee * share * conc;
        daysInRange += 1;
      } else if (i > 0 && isFullRange(opts.width)) {
        cumFees += (c.volumeUsd || 0) * opts.fee * share * conc;
        daysInRange += 1;
      }
      return {
        ts: c.ts,
        close: c.close,
        volumeUsd: c.volumeUsd || 0,
        r: r,
        inRange: inside,
        lpValueUsd: opts.capital * lpValueRatio(r, opts.width) + cumFees,
        hodlValueUsd: opts.capital * hodlValueRatio(r, opts.width),
        cumFeesUsd: cumFees
      };
    });
    var last = series[series.length - 1];
    var il = ilUsd(opts.capital, last.r, opts.width);
    return {
      days: slice.length - 1,
      startTs: slice[0].ts,
      endTs: last.ts,
      startPrice: p0,
      endPrice: last.close,
      priceChangePct: last.r - 1,
      feesUsd: last.cumFeesUsd,
      ilUsd: il,
      ilPct: positionIL(last.r, opts.width),
      lpValueUsd: last.lpValueUsd,
      hodlValueUsd: last.hodlValueUsd,
      netVsHodlUsd: last.lpValueUsd - last.hodlValueUsd,
      daysInRange: daysInRange,
      totalDays: slice.length - 1,
      series: series
    };
  }

  /* ------------------------------------------------------------------ risk */

  // Plain-language risk flags for a pool + estimate. Returns [{level, text}].
  function riskFlags(pool, est) {
    var flags = [];
    var volLiq = pool.liquidity > 0 ? pool.volume24h / pool.liquidity : NaN;
    if (isFinite(volLiq) && volLiq > 2) {
      flags.push({ level: 'high', text: '24h volume is ' + volLiq.toFixed(1) +
        'x liquidity — unusually hot; volume this high rarely persists and may include wash/incentivised flow.' });
    } else if (isFinite(volLiq) && volLiq > 0.5) {
      flags.push({ level: 'med', text: '24h volume is ' + volLiq.toFixed(2) +
        'x liquidity — fee income depends on this pace continuing.' });
    }
    if (pool.liquidity < 100000) {
      flags.push({ level: 'high', text: 'Liquidity under $100k — your position would be a large share of the pool; exit slippage and price impact are real.' });
    } else if (pool.liquidity < 1000000) {
      flags.push({ level: 'med', text: 'Liquidity under $1M — check your share of the pool before sizing up.' });
    }
    if (est && isFinite(est.aprAdjusted) && est.aprAdjusted > 2) {
      flags.push({ level: 'high', text: 'Adjusted APR above 200% — treat as an upper bound, not an expectation. Verify the fee tier and volume first.' });
    }
    if (est && est.feeSource === 'assumed-default') {
      flags.push({ level: 'med', text: 'Fee tier is an assumed DEX default (CoinGecko does not publish it for this pool). Verify on the DEX and edit the fee if needed.' });
    }
    if (est && est.width != null && est.width < 0.1) {
      flags.push({ level: 'med', text: 'Range narrower than ±10% — a normal day\'s move can push price out of range, stopping fees while IL keeps accruing vs HODL.' });
    }
    return flags;
  }

  return {
    DEX_FEE_DEFAULTS: DEX_FEE_DEFAULTS,
    FALLBACK_FEE: FALLBACK_FEE,
    dexFamily: dexFamily,
    parseFeeFromName: parseFeeFromName,
    feeTierForPool: feeTierForPool,
    impermanentLoss: impermanentLoss,
    isFullRange: isFullRange,
    rangeBounds: rangeBounds,
    concentrationFactor: concentrationFactor,
    lpValueRatio: lpValueRatio,
    hodlValueRatio: hodlValueRatio,
    positionIL: positionIL,
    ilUsd: ilUsd,
    inRange: inRange,
    feeAprBaseline: feeAprBaseline,
    dailyFeeIncome: dailyFeeIncome,
    feeAprAdjusted: feeAprAdjusted,
    breakEvenDays: breakEvenDays,
    SCENARIO_MOVES: SCENARIO_MOVES,
    scenarioTable: scenarioTable,
    backtest: backtest,
    riskFlags: riskFlags
  };
});
