/* RangeLab app — vanilla JS, no dependencies. Math lives in lp-math.js. */
(function () {
  'use strict';
  var M = window.LPMath;
  var $ = function (id) { return document.getElementById(id); };

  var PRESETS = {
    'SOL-USDC': { label: 'SOL / USDC', mintA: 'So11111111111111111111111111111111111111112', mintB: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' },
    'SOL-BONK': { label: 'SOL / BONK', mintA: 'So11111111111111111111111111111111111111112', mintB: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263' }
  };

  var state = {
    mode: 'snapshot',
    pairId: 'SOL-USDC',
    pools: [],
    selected: null,
    snapshot: null,
    fetchedAt: null,
    feeOverrides: {},       // address -> fee fraction (user edited)
    backtestDays: 30,
    loading: false
  };

  /* ---------------------------------------------------------- formatting */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtUsd(v, digits) {
    if (!isFinite(v)) return '—';
    var a = Math.abs(v), sign = v < 0 ? '-' : '';
    if (a >= 1e9) return sign + '$' + (a / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return sign + '$' + (a / 1e6).toFixed(2) + 'M';
    if (a >= 1e4) return sign + '$' + (a / 1e3).toFixed(1) + 'k';
    return sign + '$' + a.toLocaleString('en-US', {
      minimumFractionDigits: digits == null ? 0 : digits,
      maximumFractionDigits: digits == null ? 0 : digits
    });
  }
  function fmtSignedUsd(v) {
    if (!isFinite(v)) return '—';
    return (v >= 0 ? '+' : '') + fmtUsd(v, Math.abs(v) < 1000 ? 2 : 0);
  }
  function fmtPct(v, digits) {
    if (!isFinite(v)) return '—';
    return (v * 100).toFixed(digits == null ? 1 : digits) + '%';
  }
  function fmtSignedPct(v, digits) {
    if (!isFinite(v)) return '—';
    return (v >= 0 ? '+' : '') + fmtPct(v, digits);
  }
  function cls(v) { return v >= 0 ? 'pos' : 'neg'; }
  function shortAddr(a) { return a ? a.slice(0, 4) + '…' + a.slice(-4) : ''; }

  /* -------------------------------------------------------------- inputs */
  function inputs() {
    var widthPct = Number($('width').value);
    return {
      capital: Math.max(0, Number($('capital').value) || 0),
      width: widthPct >= 100 ? 1 : widthPct / 100,
      widthPct: widthPct,
      horizonDays: Math.max(1, Number($('horizon').value) || 30),
      volumeFactor: Number($('volfactor').value) / 100,
      timeInRange: Number($('inrange').value) / 100,
      concCredit: $('conc-credit').checked
    };
  }

  function estimate(pool, inp) {
    var tier = M.feeTierForPool(pool, state.feeOverrides[pool.address]);
    var conc = inp.concCredit ? M.concentrationFactor(inp.width) : 1;
    var opts = {
      volume24h: pool.volume24h, fee: tier.fee, liquidity: pool.liquidity,
      capital: inp.capital, width: inp.width,
      volumeFactor: inp.volumeFactor, timeInRange: inp.timeInRange,
      concentration: conc
    };
    var daily = M.dailyFeeIncome(opts);
    var dailyConservative = M.dailyFeeIncome(Object.assign({}, opts, { concentration: 1 }));
    var il25 = M.ilUsd(inp.capital, 1.25, inp.width);
    return {
      tier: tier, opts: opts, conc: conc,
      aprBaseline: M.feeAprBaseline(pool.volume24h, tier.fee, pool.liquidity),
      aprAdjusted: M.feeAprAdjusted(opts),
      daily: daily,
      feesHorizon: daily * inp.horizonDays,
      feesHorizonConservative: dailyConservative * inp.horizonDays,
      netAt25: daily * inp.horizonDays + il25,
      breakEven25: M.breakEvenDays(inp.capital, 1.25, inp.width, daily),
      share: inp.capital / (pool.liquidity + inp.capital)
    };
  }

  /* ----------------------------------------------------------- data layer */
  function normalizeSnapshotPool(p) {
    return {
      address: p.address, name: p.name, dex: p.dex, family: M.dexFamily(p.dex),
      baseMint: p.base_mint, quoteMint: p.quote_mint,
      liquidity: Number(p.reserve_in_usd) || 0,
      volume24h: Number(p.volume_usd && p.volume_usd.h24) || 0,
      basePriceUsd: Number(p.base_token_price_usd),
      quotePriceUsd: Number(p.quote_token_price_usd),
      priceChange24: p.price_change_percentage && p.price_change_percentage.h24,
      tx24: p.transactions && p.transactions.h24,
      created: p.pool_created_at,
      pool_fee_percentage: p.pool_fee_percentage,
      candles: p.ohlcv_day ? p.ohlcv_day.candles.map(function (c) {
        return { ts: c.ts, open: c.open, high: c.high, low: c.low, close: c.close, volumeUsd: c.volume_usd };
      }) : null,
      ohlcvMeta: p.ohlcv_day ? p.ohlcv_day.meta : null
    };
  }

  function normalizeApiPool(p) {
    var a = p.attributes, r = p.relationships;
    return {
      address: a.address, name: a.name, dex: r.dex.data.id, family: M.dexFamily(r.dex.data.id),
      baseMint: r.base_token.data.id.replace('solana_', ''),
      quoteMint: r.quote_token.data.id.replace('solana_', ''),
      liquidity: Number(a.reserve_in_usd) || 0,
      volume24h: Number(a.volume_usd && a.volume_usd.h24) || 0,
      basePriceUsd: Number(a.base_token_price_usd),
      quotePriceUsd: Number(a.quote_token_price_usd),
      priceChange24: a.price_change_percentage && a.price_change_percentage.h24,
      tx24: a.transactions && a.transactions.h24,
      created: a.pool_created_at,
      pool_fee_percentage: a.pool_fee_percentage != null ? a.pool_fee_percentage : null,
      candles: null, ohlcvMeta: null
    };
  }

  function proxyBase() {
    var fromQuery = new URLSearchParams(location.search).get('proxy');
    return (fromQuery || $('proxy-base').value.trim() ||
      localStorage.getItem('rangelab_proxy_base') ||
      (window.RANGELAB_CONFIG && window.RANGELAB_CONFIG.PROXY_BASE) || '').replace(/\/$/, '');
  }

  function fetchCg(path) {
    var url, headers = { accept: 'application/json' };
    if (state.mode === 'proxy') {
      var base = proxyBase();
      if (!base) return Promise.reject(new Error('No proxy base URL configured. Paste one in the Live data panel, or use Snapshot / own-key mode.'));
      url = base + '/cg/' + path;
    } else {
      var key = $('own-key').value.trim() || localStorage.getItem('rangelab_cg_key') || '';
      if (!key) return Promise.reject(new Error('No CoinGecko API key entered. Paste your own key, or use Snapshot / proxy mode.'));
      url = 'https://pro-api.coingecko.com/api/v3/' + path;
      headers['x-cg-pro-api-key'] = key;
    }
    return fetch(url, { headers: headers }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (!res.ok) {
          var msg = (body && body.error && (body.error.message || body.error)) ||
            ('HTTP ' + res.status);
          throw new Error('CoinGecko request failed: ' + msg);
        }
        return body;
      });
    });
  }

  function currentMints() {
    if (state.pairId === 'custom') {
      return { label: 'Custom pair', mintA: $('mint-a').value.trim(), mintB: $('mint-b').value.trim() };
    }
    return PRESETS[state.pairId];
  }
  var MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

  function loadLive() {
    var pair = currentMints();
    if (!MINT_RE.test(pair.mintA) || !MINT_RE.test(pair.mintB)) {
      showBanner('Both mints must be valid Solana addresses (base58, 32–44 chars).');
      return Promise.resolve();
    }
    setLoading(true);
    hideBanner();
    // Page through mint A's pools, then mint B's first page if needed; keep
    // only exact pair matches on Raydium / Orca / Meteora.
    var paths = [1, 2, 3].map(function (p) {
      return 'onchain/networks/solana/tokens/' + pair.mintA + '/pools?page=' + p;
    });
    var found = {};
    function collect(body) {
      (body.data || []).forEach(function (p) {
        var pool = normalizeApiPool(p);
        var mints = [pool.baseMint, pool.quoteMint].sort().join(',');
        if (pool.family && mints === [pair.mintA, pair.mintB].sort().join(',')) {
          found[pool.address] = pool;
        }
      });
    }
    return paths.reduce(function (chain, path) {
      return chain.then(function () { return fetchCg(path).then(collect); });
    }, Promise.resolve())
      .then(function () {
        if (Object.keys(found).length < 3) {
          return fetchCg('onchain/networks/solana/tokens/' + pair.mintB + '/pools?page=1').then(collect);
        }
      })
      .then(function () {
        var pools = Object.values(found)
          .sort(function (a, b) { return b.liquidity - a.liquidity; }).slice(0, 12);
        if (!pools.length) throw new Error('No Raydium / Orca / Meteora pools found for this pair on CoinGecko.');
        state.pools = pools;
        state.selected = pools[0].address;
        state.fetchedAt = new Date().toISOString();
        if (state.mode === 'proxy') localStorage.setItem('rangelab_proxy_base', proxyBase());
        if (state.mode === 'ownkey' && $('own-key').value.trim()) {
          localStorage.setItem('rangelab_cg_key', $('own-key').value.trim());
        }
        render();
        return ensureOhlcv(selectedPool());
      })
      .catch(function (err) {
        showBanner(esc(err.message) + ' <button class="ghost" id="banner-snapshot">Use snapshot instead</button>');
        var b = $('banner-snapshot');
        if (b) b.addEventListener('click', function () { setMode('snapshot'); });
      })
      .then(function () { setLoading(false); });
  }

  function ensureOhlcv(pool) {
    if (!pool || pool.candles || state.mode === 'snapshot') return Promise.resolve();
    return fetchCg('onchain/networks/solana/pools/' + pool.address + '/ohlcv/day?aggregate=1&limit=31')
      .then(function (body) {
        var list = (body.data && body.data.attributes && body.data.attributes.ohlcv_list) || [];
        pool.candles = list.map(function (c) {
          return { ts: c[0] * 1000, open: c[1], high: c[2], low: c[3], close: c[4], volumeUsd: c[5] };
        }).sort(function (a, b) { return a.ts - b.ts; });
        pool.ohlcvMeta = body.meta || null;
        render();
      })
      .catch(function (err) { showBanner('OHLCV fetch failed: ' + esc(err.message)); });
  }

  function loadSnapshot() {
    return fetch('data/snapshot.json')
      .then(function (r) { if (!r.ok) throw new Error('snapshot.json HTTP ' + r.status); return r.json(); })
      .then(function (snap) {
        state.snapshot = snap;
        applySnapshotPair();
      })
      .catch(function (err) {
        showBanner('Could not load data/snapshot.json (' + esc(err.message) +
          '). If you opened this file directly, serve it instead: <code>python3 -m http.server</code>');
      });
  }

  function applySnapshotPair() {
    if (!state.snapshot) return;
    var pairId = state.pairId === 'custom' ? 'SOL-USDC' : state.pairId;
    var pair = state.snapshot.pairs[pairId];
    state.pools = pair.pools.map(normalizeSnapshotPool);
    state.selected = state.pools[0] && state.pools[0].address;
    state.fetchedAt = state.snapshot.fetched_at;
    render();
  }

  function selectedPool() {
    return state.pools.find(function (p) { return p.address === state.selected; }) || state.pools[0];
  }

  /* --------------------------------------------------------------- charts */
  function lineChart(series, opts) {
    // series: [{label, color, points:[{x,y}]}], opts: {w,h,yFmt,xFmt,zeroLine,shade:[x0,x1]}
    var w = opts.w || 560, h = opts.h || 220, padL = 58, padR = 10, padT = 12, padB = 26;
    var xs = [], ys = [];
    series.forEach(function (s) { s.points.forEach(function (p) { xs.push(p.x); ys.push(p.y); }); });
    var xMin = Math.min.apply(null, xs), xMax = Math.max.apply(null, xs);
    var yMin = Math.min.apply(null, ys), yMax = Math.max.apply(null, ys);
    if (opts.zeroLine) { yMin = Math.min(yMin, 0); yMax = Math.max(yMax, 0); }
    var yPad = (yMax - yMin) * 0.08 || 1; yMin -= yPad; yMax += yPad;
    var X = function (x) { return padL + (x - xMin) / (xMax - xMin) * (w - padL - padR); };
    var Y = function (y) { return padT + (yMax - y) / (yMax - yMin) * (h - padT - padB); };
    var out = ['<svg viewBox="0 0 ' + w + ' ' + h + '" role="img">'];
    if (opts.shade) {
      out.push('<rect x="' + X(Math.max(opts.shade[0], xMin)) + '" y="' + padT +
        '" width="' + Math.max(0, X(Math.min(opts.shade[1], xMax)) - X(Math.max(opts.shade[0], xMin))) +
        '" height="' + (h - padT - padB) + '" fill="rgba(46,230,168,.07)"/>');
    }
    [yMin + yPad, (yMin + yMax) / 2, yMax - yPad].forEach(function (y) {
      out.push('<line x1="' + padL + '" x2="' + (w - padR) + '" y1="' + Y(y) + '" y2="' + Y(y) +
        '" stroke="#1d2a38" stroke-width="1"/><text x="' + (padL - 6) + '" y="' + (Y(y) + 4) +
        '" fill="#5d7186" font-size="10.5" text-anchor="end" font-family="monospace">' +
        esc(opts.yFmt(y)) + '</text>');
    });
    if (opts.zeroLine) {
      out.push('<line x1="' + padL + '" x2="' + (w - padR) + '" y1="' + Y(0) + '" y2="' + Y(0) +
        '" stroke="#3d5269" stroke-dasharray="4 3"/>');
    }
    [xMin, (xMin + xMax) / 2, xMax].forEach(function (x) {
      out.push('<text x="' + X(x) + '" y="' + (h - 8) + '" fill="#5d7186" font-size="10.5" ' +
        'text-anchor="middle" font-family="monospace">' + esc(opts.xFmt(x)) + '</text>');
    });
    series.forEach(function (s) {
      var d = s.points.map(function (p, i) {
        return (i ? 'L' : 'M') + X(p.x).toFixed(1) + ' ' + Y(p.y).toFixed(1);
      }).join(' ');
      out.push('<path d="' + d + '" fill="none" stroke="' + s.color + '" stroke-width="2"/>');
    });
    out.push('</svg>');
    return out.join('');
  }

  function barChart(values, labels) {
    var w = 560, h = 160, padL = 58, padR = 10, padT = 10, padB = 24;
    var max = Math.max.apply(null, values.concat([1]));
    var bw = (w - padL - padR) / values.length;
    var out = ['<svg viewBox="0 0 ' + w + ' ' + h + '" role="img">'];
    out.push('<text x="' + (padL - 6) + '" y="' + (padT + 4) + '" fill="#5d7186" font-size="10.5" ' +
      'text-anchor="end" font-family="monospace">' + esc(fmtUsd(max)) + '</text>');
    values.forEach(function (v, i) {
      var bh = (v / max) * (h - padT - padB);
      out.push('<rect x="' + (padL + i * bw + 1) + '" y="' + (h - padB - bh) + '" width="' +
        Math.max(1, bw - 2) + '" height="' + bh + '" fill="#2b6cb0" rx="1"><title>' +
        esc(labels[i] + ': ' + fmtUsd(v)) + '</title></rect>');
    });
    out.push('<text x="' + padL + '" y="' + (h - 7) + '" fill="#5d7186" font-size="10.5" font-family="monospace">' +
      esc(labels[0] || '') + '</text>');
    out.push('<text x="' + (w - padR) + '" y="' + (h - 7) + '" fill="#5d7186" font-size="10.5" ' +
      'text-anchor="end" font-family="monospace">' + esc(labels[labels.length - 1] || '') + '</text>');
    out.push('</svg>');
    return out.join('');
  }

  /* -------------------------------------------------------------- renders */
  function renderStatus() {
    var el = $('data-status');
    if (!state.fetchedAt) { el.textContent = 'No data loaded'; return; }
    var when = new Date(state.fetchedAt).toLocaleString();
    if (state.mode === 'snapshot') {
      el.innerHTML = '<b>Snapshot</b> · real CoinGecko data fetched ' + esc(when) + ' · not live';
    } else {
      el.innerHTML = '<span class="live">● Live</span> · CoinGecko via ' +
        (state.mode === 'proxy' ? 'proxy' : 'your key') + ' · ' + esc(when);
    }
  }

  function renderControls() {
    var inp = inputs();
    $('width-out').textContent = inp.widthPct >= 100 ? 'Full range' : '±' + inp.widthPct + '%';
    var bounds = M.rangeBounds(inp.width);
    $('width-hint').textContent = inp.widthPct >= 100
      ? 'Constant-product position, always in range, concentration factor 1×.'
      : 'Range = entry price ÷' + (1 + inp.width).toFixed(2) + ' to ×' + (1 + inp.width).toFixed(2) +
        ' · concentration factor ' + M.concentrationFactor(inp.width).toFixed(1) + '× (upper bound).';
    $('volfactor-out').textContent = $('volfactor').value + '%';
    $('inrange-out').textContent = $('inrange').value + '%';
  }

  function renderTable(inp) {
    var pair = currentMints();
    $('compare-title').textContent = 'Pool comparison — ' + pair.label;
    $('compare-lede').textContent = state.pools.length + ' Raydium / Orca / Meteora pools · ' +
      fmtUsd(inp.capital) + ' capital · ' +
      (inp.widthPct >= 100 ? 'full range' : '±' + inp.widthPct + '% range') +
      ' · ' + inp.horizonDays + '-day horizon · volume at ' + Math.round(inp.volumeFactor * 100) +
      '% of last 24h · in range ' + Math.round(inp.timeInRange * 100) + '% of the time.';
    var rows = state.pools.map(function (pool) {
      var est = estimate(pool, inp);
      var volLiq = pool.liquidity > 0 ? pool.volume24h / pool.liquidity : NaN;
      var sel = pool.address === state.selected ? ' class="selected"' : '';
      return '<tr data-addr="' + esc(pool.address) + '"' + sel + '>' +
        '<td><span class="dex-chip dex-' + esc(pool.family) + '">' + esc(pool.family) + '</span>' +
          '<span class="pool-name">' + esc(pool.name) + '</span>' +
          '<span class="pool-sub">' + esc(pool.dex) + ' · ' + esc(shortAddr(pool.address)) +
          ' · share ' + fmtPct(est.share, 3) + '</span></td>' +
        '<td>' + fmtUsd(pool.liquidity) + '</td>' +
        '<td>' + fmtUsd(pool.volume24h) + '</td>' +
        '<td class="' + (volLiq > 2 ? 'neg' : volLiq > 0.5 ? 'warn' : '') + '">' +
          (isFinite(volLiq) ? volLiq.toFixed(2) + '×' : '—') + '</td>' +
        '<td><input class="fee-input" data-fee="' + esc(pool.address) + '" type="number" step="0.01" min="0.001" max="10" value="' +
          (est.tier.fee * 100).toFixed(3).replace(/0+$/, '').replace(/\.$/, '') + '">% ' +
          '<span class="tag tag-' + est.tier.source + '">' +
          ({ 'assumed-default': 'assumed', name: 'in name', user: 'yours', api: 'api' })[est.tier.source] +
          '</span></td>' +
        '<td>' + fmtPct(est.aprBaseline) + '</td>' +
        '<td class="apr-adj">' + fmtPct(est.aprAdjusted) + '</td>' +
        '<td>' + fmtUsd(est.feesHorizon, est.feesHorizon < 1000 ? 2 : 0) + '</td>' +
        '<td class="' + cls(est.netAt25) + '">' + fmtSignedUsd(est.netAt25) + '</td>' +
        '<td>' + (isFinite(est.breakEven25) ? Math.ceil(est.breakEven25) + ' d' : 'never') + '</td></tr>';
    }).join('');
    $('pool-rows').innerHTML = rows ||
      '<tr><td colspan="10" style="text-align:left;color:var(--muted)">No pools loaded yet.</td></tr>';
    Array.prototype.forEach.call(document.querySelectorAll('#pool-rows tr[data-addr]'), function (tr) {
      tr.addEventListener('click', function (ev) {
        if (ev.target.classList.contains('fee-input')) return;
        state.selected = tr.getAttribute('data-addr');
        render();
        ensureOhlcv(selectedPool());
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll('.fee-input'), function (input) {
      input.addEventListener('change', function () {
        var v = Number(input.value);
        if (v > 0 && v <= 10) state.feeOverrides[input.getAttribute('data-fee')] = v / 100;
        render();
      });
      input.addEventListener('click', function (ev) { ev.stopPropagation(); });
    });
  }

  function renderDetail(inp) {
    var pool = selectedPool();
    var body = $('detail-body');
    if (!pool) { body.innerHTML = '<p class="lede">Select a pool above.</p>'; return; }
    var est = estimate(pool, inp);
    $('detail-title').innerHTML = esc(pool.family) + ' · ' + esc(pool.name) +
      ' <span class="addr"><a target="_blank" rel="noopener" href="https://solscan.io/account/' +
      esc(pool.address) + '">' + esc(shortAddr(pool.address)) + ' ↗</a></span>';

    var scenarios = M.scenarioTable(Object.assign({}, est.opts, { horizonDays: inp.horizonDays }));
    var scenRows = scenarios.map(function (s) {
      var consNet = est.feesHorizonConservative + s.ilUsd;
      return '<tr><td>' + fmtSignedPct(s.move, 0) + (s.inRangeAtEnd ? '' : ' <span class="tag tag-assumed">out of range</span>') + '</td>' +
        '<td class="neg">' + fmtPct(s.ilPct, 2) + '</td>' +
        '<td class="' + cls(s.ilUsd) + '">' + fmtSignedUsd(s.ilUsd) + '</td>' +
        '<td class="pos">+' + fmtUsd(s.feesUsd, s.feesUsd < 1000 ? 2 : 0) + '</td>' +
        '<td class="' + cls(s.netVsHodlUsd) + '"><strong>' + fmtSignedUsd(s.netVsHodlUsd) + '</strong></td>' +
        '<td class="' + cls(consNet) + '">' + fmtSignedUsd(consNet) + '</td>' +
        '<td>' + fmtUsd(s.lpValueUsd) + '</td><td>' + fmtUsd(s.hodlValueUsd) + '</td></tr>';
    }).join('');

    // IL / net curve
    var ilPts = [], netPts = [];
    for (var r = 0.3; r <= 2.501; r += 0.025) {
      ilPts.push({ x: r - 1, y: M.ilUsd(inp.capital, r, inp.width) / inp.capital });
      netPts.push({ x: r - 1, y: (M.ilUsd(inp.capital, r, inp.width) + est.feesHorizon) / inp.capital });
    }
    var bounds = M.rangeBounds(inp.width);
    var ilChart = lineChart([
      { label: 'Net vs HODL', color: '#2ee6a8', points: netPts },
      { label: 'IL only', color: '#ff6b6b', points: ilPts }
    ], {
      zeroLine: true,
      shade: inp.widthPct >= 100 ? null : [bounds.a - 1, bounds.b - 1],
      yFmt: function (y) { return fmtPct(y, 0); },
      xFmt: function (x) { return fmtSignedPct(x, 0); }
    });

    // Backtest
    var btHtml = '<p class="lede">No OHLCV loaded for this pool yet' +
      (state.mode === 'snapshot' ? '.' : ' — fetching…') + '</p>';
    if (pool.candles && pool.candles.length > 7) {
      var btOpts = { capital: inp.capital, fee: est.tier.fee, liquidity: pool.liquidity,
        width: inp.width, concentration: est.conc };
      var bt = M.backtest(pool.candles, Object.assign({}, btOpts, { days: state.backtestDays }));
      var bt7 = M.backtest(pool.candles, Object.assign({}, btOpts, { days: 7 }));
      var bt30 = M.backtest(pool.candles, Object.assign({}, btOpts, { days: 30 }));
      var meta = pool.ohlcvMeta;
      var priceLabel = meta ? (meta.base.symbol + ' in ' + meta.quote.symbol) : 'pool price';
      var btChart = lineChart([
        { label: 'LP + fees', color: '#2ee6a8', points: bt.series.map(function (s) { return { x: s.ts, y: s.lpValueUsd }; }) },
        { label: 'HODL', color: '#5db4ff', points: bt.series.map(function (s) { return { x: s.ts, y: s.hodlValueUsd }; }) }
      ], {
        yFmt: function (y) { return fmtUsd(y); },
        xFmt: function (x) { return new Date(x).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); }
      });
      var volCandles = pool.candles.slice(-30);
      var volChart = barChart(
        volCandles.map(function (c) { return c.volumeUsd; }),
        volCandles.map(function (c) { return new Date(c.ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); }));
      var avgVol = volCandles.reduce(function (s, c) { return s + c.volumeUsd; }, 0) / volCandles.length;
      function btRow(label, b) {
        if (!b) return '';
        return '<tr><td>Past ' + label + '</td><td class="' + cls(b.priceChangePct) + '">' + fmtSignedPct(b.priceChangePct) + '</td>' +
          '<td class="pos">+' + fmtUsd(b.feesUsd, b.feesUsd < 1000 ? 2 : 0) + '</td>' +
          '<td class="' + cls(b.ilUsd) + '">' + fmtSignedUsd(b.ilUsd) + '</td>' +
          '<td class="' + cls(b.netVsHodlUsd) + '"><strong>' + fmtSignedUsd(b.netVsHodlUsd) + '</strong></td>' +
          '<td class="' + cls(b.feesUsd / est.conc + b.ilUsd) + '">' + fmtSignedUsd(b.feesUsd / est.conc + b.ilUsd) + '</td>' +
          '<td>' + b.daysInRange + '/' + b.totalDays + ' d</td></tr>';
      }
      btHtml =
        '<div class="toggle-row"><span style="color:var(--muted);font-size:13px">Chart window:</span>' +
        '<button class="seg' + (state.backtestDays === 7 ? ' active' : '') + '" data-bt="7">7d</button>' +
        '<button class="seg' + (state.backtestDays === 30 ? ' active' : '') + '" data-bt="30">30d</button></div>' +
        '<div class="grid2">' +
          '<div class="chart-box"><h3>Backtest-lite: LP vs HODL (' + state.backtestDays + 'd, real OHLCV)</h3>' +
          '<p>Enter ' + fmtUsd(inp.capital) + ' at the first close, hold the same range, no rebalancing. ' +
          'Price (' + esc(priceLabel) + ') moved ' + fmtSignedPct(bt.priceChangePct) + ' over the window; ' +
          'fees use each day\'s real pool volume. Data by CoinGecko.</p>' + btChart +
          '<div class="legend"><span><i style="background:#2ee6a8"></i>LP + collected fees</span>' +
          '<span><i style="background:#5db4ff"></i>HODL entry mix</span></div></div>' +
          '<div class="chart-box"><h3>Daily pool volume, last 30d (USD)</h3>' +
          '<p>Average ' + fmtUsd(avgVol) + '/day vs last-24h ' + fmtUsd(pool.volume24h) + ' (' +
          (pool.volume24h >= avgVol
            ? '24h is above the 30d average — headline APR is flattered by a hot day.'
            : '24h is below the 30d average — headline APR is not flattered by a hot day, but the average itself may include exceptional days.') +
          ' Data by CoinGecko.</p>' +
          volChart + '</div>' +
        '</div>' +
        '<div class="table-wrap" style="margin-top:12px"><table><thead><tr>' +
        '<th>Window</th><th>Price move</th><th>Fees earned*</th><th>IL vs HODL</th><th>Net vs HODL*</th><th>Net (cons.)</th><th>Days in range</th>' +
        '</tr></thead><tbody>' + btRow('7 days', bt7) + btRow('30 days', bt30) + '</tbody></table></div>' +
        '<p class="footnote">Backtest simplifications: today\'s liquidity is used for every past day ' +
        '(CoinGecko has no historical reserve series), fees are held as cash (not compounded), ' +
        'in-range is judged on daily closes, and the concentration factor is the same upper bound as above. ' +
        'Past volume includes whatever flow actually happened — it is not a promise.</p>';
    }

    var flags = M.riskFlags(
      { liquidity: pool.liquidity, volume24h: pool.volume24h },
      { aprAdjusted: est.aprAdjusted, feeSource: est.tier.source, width: inp.width });
    var flagsHtml = flags.length
      ? '<ul class="risks">' + flags.map(function (f) {
          return '<li class="' + f.level + '">' + esc(f.text) + '</li>';
        }).join('') + '</ul>'
      : '<p class="lede">No pool-level risk flags triggered at these inputs. Volume can still dry up and price can still exit your range.</p>';

    body.innerHTML =
      '<div class="kpis">' +
        kpi('Liquidity (reserve)', fmtUsd(pool.liquidity), 'USD total, CoinGecko') +
        kpi('Volume 24h', fmtUsd(pool.volume24h), pool.tx24 ? (pool.tx24.buys + pool.tx24.sells).toLocaleString() + ' txns' : '') +
        kpi('Fee tier', fmtPct(est.tier.fee, 3), ({ 'assumed-default': 'assumed DEX default', name: 'from pool name', user: 'set by you', api: 'from CoinGecko' })[est.tier.source]) +
        kpi('Baseline APR', fmtPct(est.aprBaseline), 'full-range, TVL pro-rata') +
        kpi('Adjusted APR*', fmtPct(est.aprAdjusted), '×' + est.conc.toFixed(1) + ' conc. · upper bound') +
        kpi('Fees / ' + inp.horizonDays + 'd*', fmtUsd(est.feesHorizon, est.feesHorizon < 1000 ? 2 : 0),
            'conservative: ' + fmtUsd(est.feesHorizonConservative, est.feesHorizonConservative < 1000 ? 2 : 0)) +
      '</div>' +
      flagsHtml +
      '<div class="grid-detail">' +
        '<div class="chart-box"><h3>Net vs HODL by price move (' + inp.horizonDays + 'd horizon)</h3>' +
        '<p>Green = estimated fees minus IL. Red = IL alone. Shaded band = your range. ' +
        'Outside it you stop earning fees (modelled via time-in-range) while IL keeps growing vs HODL.</p>' +
        ilChart +
        '<div class="legend"><span><i style="background:#2ee6a8"></i>Net vs HODL</span>' +
        '<span><i style="background:#ff6b6b"></i>IL only</span></div></div>' +
        '<div class="chart-box"><h3>Scenario table</h3>' +
        '<p>End-of-horizon outcomes. “Net (conservative)” uses fees with no concentration credit.</p>' +
        '<div class="table-wrap"><table><thead><tr><th>Move</th><th>IL %</th><th>IL $</th><th>Fees*</th>' +
        '<th>Net*</th><th>Net (cons.)</th><th>LP value</th><th>HODL value</th></tr></thead>' +
        '<tbody>' + scenRows + '</tbody></table></div></div>' +
      '</div>' +
      '<h3 style="margin:18px 0 6px;font-size:15px">What actually happened: backtest-lite on real history</h3>' +
      btHtml;

    Array.prototype.forEach.call(body.querySelectorAll('[data-bt]'), function (b) {
      b.addEventListener('click', function () {
        state.backtestDays = Number(b.getAttribute('data-bt'));
        render();
      });
    });
  }

  function kpi(k, v, s) {
    return '<div class="kpi"><div class="k">' + esc(k) + '</div><div class="v">' + esc(v) +
      '</div><div class="s">' + esc(s) + '</div></div>';
  }

  function renderMethodology(inp) {
    var conc = M.concentrationFactor(inp.width);
    $('methodology-body').innerHTML =
      '<h3>Fee income</h3>' +
      '<div class="formula">baseline APR = volume24h × fee × 365 ÷ liquidity</div>' +
      '<div class="formula" style="margin-top:6px">daily fees = volume24h × volumeFactor × fee × capital÷(liquidity+capital) × concentration × timeInRange</div>' +
      '<ul>' +
      '<li><strong>Baseline APR</strong> is the conservative anchor: your capital earns the pool\'s fee rate pro-rata to TVL, as in a full-range AMM. It assumes the last 24h of volume repeats every day for a year — use the volume slider to haircut it, and compare 24h volume with the 30-day average in the volume chart.</li>' +
      '<li><strong>Concentration factor</strong> = 1 ÷ (1 − 1/√(1+width))' +
        (inp.widthPct >= 100 ? ' = 1× at full range.' : ' = <strong>' + conc.toFixed(1) + '×</strong> at ±' + inp.widthPct + '%.') +
        ' That is the liquidity-density gain versus a hypothetical full-range pool. A real Raydium CLMM / Orca Whirlpool / Meteora DLMM pool is <em>already</em> concentrated, and CoinGecko reports total reserve, not active in-range liquidity — so adjusted APR and fees are an <strong>upper bound</strong>, not an expectation. Turn the concentration credit off for the conservative case; both are shown side by side.</li>' +
      '<li><strong>Fee tier:</strong> CoinGecko\'s <code>pool_fee_percentage</code> is null on the Solana pools we tested. RangeLab uses, in order: your edited value → API value if present → tier embedded in the pool name (e.g. “SOL / USDC 0.01%”) → a labelled assumed DEX default (Raydium AMM 0.25%, Raydium CLMM 0.05%, Orca 0.05%, Meteora 0.10% — Meteora DLMM fees are dynamic). Verify the tier on the DEX before committing capital; the estimate scales linearly with it.</li>' +
      '</ul>' +
      '<h3>Impermanent loss</h3>' +
      '<div class="formula">full range: IL(r) = 2√r ÷ (1+r) − 1, &nbsp; r = price ÷ entry price &nbsp;(r=2 → −5.72%)</div>' +
      '<ul>' +
      '<li>Concentrated positions use standard Uniswap-v3-style position maths with range [entry÷(1+w), entry×(1+w)]: inside the range IL is amplified versus full range; above the range the position is 100% quote asset and stops participating in upside; below it, 100% base asset.</li>' +
      '<li>IL is measured against holding the entry token mix (50/50 by value at entry for a centred range). LP value and HODL value are both shown so you can see the dollar gap, not just a percentage.</li>' +
      '<li><strong>Break-even days</strong> = |IL $ at the stated move| ÷ estimated daily fees. If price exits your range, fees stop and break-even stretches — that is what the time-in-range assumption is for.</li>' +
      '</ul>' +
      '<h3>Backtest-lite</h3>' +
      '<ul>' +
      '<li>Real daily OHLCV candles (with USD volume) from CoinGecko for the selected pool. Enter at the first close, hold the same range, <strong>no rebalancing</strong>, fees collected on days whose close is in range, held as cash.</li>' +
      '<li>Historical liquidity is not available from CoinGecko, so today\'s reserve stands in for every past day. If the pool was thinner then, real fee share was higher, and vice versa.</li>' +
      '<li>Daily closes hide intraday range exits; a position can be out of range intra-day and back by the close.</li>' +
      '</ul>' +
      '<h3>What is NOT modelled</h3>' +
      '<ul>' +
      '<li>Gas / transaction costs, slippage on entry and exit, and price impact of your own position in thin pools.</li>' +
      '<li>Rewards/incentives (some pools pay extra emissions — not in CoinGecko pool data), Meteora dynamic-fee surges, and protocol fee cuts taken by the DEX.</li>' +
      '<li>Volume quality: wash trading or incentivised flow inflates volume and therefore every APR on this page. Vol/Liq above ~0.5× deserves suspicion; above 2×, a lot of it.</li>' +
      '<li>Smart-contract, oracle and depeg risk. A stablecoin leg can depeg; a pool can be exploited. No APR compensates for losing the principal.</li>' +
      '</ul>' +
      '<p>Market data by <a href="https://www.coingecko.com" target="_blank" rel="noopener">CoinGecko</a>. ' +
      'Endpoints used: <code>onchain/networks/solana/tokens/{mint}/pools</code>, ' +
      '<code>onchain/networks/solana/pools/{pool}/ohlcv/day</code>. ' +
      'Snapshot mode uses real data captured at the timestamp in the header — labelled, never presented as live.</p>';
  }

  function render() {
    var inp = inputs();
    renderStatus();
    renderControls();
    renderTable(inp);
    renderDetail(inp);
    renderMethodology(inp);
  }

  /* ----------------------------------------------------------------- misc */
  function showBanner(html) {
    var b = $('banner');
    b.innerHTML = html;
    b.classList.remove('hidden');
  }
  function hideBanner() { $('banner').classList.add('hidden'); }
  function setLoading(on) {
    state.loading = on;
    $('load-live').disabled = on;
    $('load-live').textContent = on ? 'Fetching…' : 'Fetch live pools';
  }

  function setMode(mode) {
    state.mode = mode;
    ['snapshot', 'proxy', 'ownkey'].forEach(function (m) {
      $('mode-' + m).classList.toggle('active', m === mode);
    });
    $('live-config').classList.toggle('hidden', mode === 'snapshot');
    $('proxy-config').classList.toggle('hidden', mode !== 'proxy');
    $('ownkey-config').classList.toggle('hidden', mode !== 'ownkey');
    hideBanner();
    if (mode === 'snapshot') {
      if (state.pairId === 'custom') {
        showBanner('Custom pairs need live data — showing SOL / USDC snapshot instead. Switch to Live · proxy or Live · own key to fetch your mints.');
      }
      applySnapshotPair();
    } else if (mode === 'proxy' && proxyBase()) {
      loadLive();
    } else if (mode === 'ownkey' && (localStorage.getItem('rangelab_cg_key') || $('own-key').value.trim())) {
      loadLive();
    } else {
      renderStatus();
    }
  }

  function init() {
    // Restore saved live config (never any bundled key — there is none).
    var savedProxy = new URLSearchParams(location.search).get('proxy') ||
      localStorage.getItem('rangelab_proxy_base') ||
      (window.RANGELAB_CONFIG && window.RANGELAB_CONFIG.PROXY_BASE) || '';
    if (savedProxy) $('proxy-base').value = savedProxy;
    if (localStorage.getItem('rangelab_cg_key')) $('own-key').value = localStorage.getItem('rangelab_cg_key');

    ['snapshot', 'proxy', 'ownkey'].forEach(function (m) {
      $('mode-' + m).addEventListener('click', function () { setMode(m); });
    });
    $('pair-select').addEventListener('change', function () {
      state.pairId = $('pair-select').value;
      $('custom-mints').classList.toggle('hidden', state.pairId !== 'custom');
      if (state.mode === 'snapshot') {
        if (state.pairId === 'custom') {
          showBanner('Custom pairs need live data — switch to Live · proxy or Live · own key. Showing SOL / USDC snapshot meanwhile.');
        } else hideBanner();
        applySnapshotPair();
      } else if (state.pairId !== 'custom') {
        loadLive();
      }
    });
    ['capital', 'width', 'horizon', 'volfactor', 'inrange', 'conc-credit'].forEach(function (id) {
      $(id).addEventListener('input', render);
      $(id).addEventListener('change', render);
    });
    $('load-live').addEventListener('click', loadLive);

    loadSnapshot().then(function () {
      // If a proxy is preconfigured (deployment config or ?proxy=), go live.
      if (proxyBase()) setMode('proxy');
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
