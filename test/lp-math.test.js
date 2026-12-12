'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../js/lp-math.js');

const near = (a, b, eps = 1e-9) =>
  assert.ok(Math.abs(a - b) <= eps, `${a} !~= ${b} (eps ${eps})`);

test('constant-product IL: known values', () => {
  near(M.impermanentLoss(1), 0);
  near(M.impermanentLoss(2), -0.05719095841793653, 1e-12); // 2x -> -5.72%
  near(M.impermanentLoss(0.5), M.impermanentLoss(2), 1e-15); // symmetric
  near(M.impermanentLoss(4), -0.2, 1e-12);                  // 4x -> -20%
  near(M.impermanentLoss(1.25), -0.0061920100007936, 1e-12);
  assert.ok(Number.isNaN(M.impermanentLoss(0)));
  assert.ok(Number.isNaN(M.impermanentLoss(-1)));
});

test('full-range position IL equals CP formula', () => {
  for (const r of [0.25, 0.5, 0.9, 1, 1.1, 1.5, 2, 3]) {
    near(M.positionIL(r, 1), M.impermanentLoss(r), 1e-12);
    near(M.lpValueRatio(r, 1), Math.sqrt(r), 1e-12);
    near(M.hodlValueRatio(r, 1), (r + 1) / 2, 1e-12);
  }
});

test('concentrated IL is worse than full-range inside the range', () => {
  // +/-25% range, price +10%: CL IL must exceed full-range IL in magnitude.
  const cl = M.positionIL(1.1, 0.25);
  const full = M.positionIL(1.1, 1);
  assert.ok(cl < full, `CL ${cl} should be < full ${full}`);
  near(M.positionIL(1, 0.25), 0, 1e-12);
  near(M.lpValueRatio(1, 0.25), 1, 1e-12);
  near(M.hodlValueRatio(1, 0.25), 1, 1e-12);
});

test('concentrated position caps out above range, all-base below range', () => {
  const w = 0.25; // range [0.8, 1.25]
  // Far above range: LP value flat (all quote), HODL keeps growing.
  near(M.lpValueRatio(2, w), M.lpValueRatio(3, w), 1e-12);
  assert.ok(M.hodlValueRatio(3, w) > M.hodlValueRatio(2, w));
  // Far below range: LP value proportional to r (all base asset).
  near(M.lpValueRatio(0.4, w) / 0.4, M.lpValueRatio(0.2, w) / 0.2, 1e-12);
  assert.equal(M.inRange(1.1, w), true);
  assert.equal(M.inRange(1.3, w), false);
  assert.equal(M.inRange(0.7, w), false);
  assert.equal(M.inRange(100, 1), true);
});

test('concentration factor: known values, monotone in width', () => {
  near(M.concentrationFactor(1), 1);
  near(M.concentrationFactor(0.1), 1 / (1 - 1 / Math.sqrt(1.1)), 1e-12);
  assert.ok(M.concentrationFactor(0.1) > 21 && M.concentrationFactor(0.1) < 22);
  assert.ok(M.concentrationFactor(0.05) > M.concentrationFactor(0.1));
  assert.ok(M.concentrationFactor(0.1) > M.concentrationFactor(0.5));
  assert.ok(M.concentrationFactor(0.5) > 1);
});

test('fee-tier parsing from pool names', () => {
  near(M.parseFeeFromName('SOL / USDC 0.01%'), 0.0001, 1e-15);
  near(M.parseFeeFromName('Bonk / SOL 0.25%'), 0.0025, 1e-15);
  near(M.parseFeeFromName('SOL / USDC 1%'), 0.01, 1e-15);
  assert.equal(M.parseFeeFromName('SOL / USDC'), null);
  assert.equal(M.parseFeeFromName(''), null);
  assert.equal(M.parseFeeFromName(null), null);
  assert.equal(M.parseFeeFromName('FAKE / SOL 99%'), null); // implausible
  assert.equal(M.parseFeeFromName('FAKE / SOL 0%'), null);
});

test('fee tier resolution priority and provenance', () => {
  assert.deepEqual(
    M.feeTierForPool({ name: 'SOL / USDC 0.01%', dex: 'raydium-clmm' }),
    { fee: 0.0001, source: 'name' });
  assert.deepEqual(
    M.feeTierForPool({ name: 'SOL / USDC', dex: 'orca' }),
    { fee: 0.0005, source: 'assumed-default' });
  assert.deepEqual(
    M.feeTierForPool({ name: 'SOL / USDC', dex: 'raydium' }),
    { fee: 0.0025, source: 'assumed-default' });
  assert.deepEqual(
    M.feeTierForPool({ name: 'X / Y', dex: 'unknown-dex', pool_fee_percentage: 0.3 }),
    { fee: 0.003, source: 'api' });
  assert.deepEqual(
    M.feeTierForPool({ name: 'SOL / USDC 0.01%', dex: 'orca' }, 0.001),
    { fee: 0.001, source: 'user' });
});

test('baseline fee APR math', () => {
  // $10M volume, 0.05% fee, $10M liquidity -> 0.1825 = 18.25% APR
  near(M.feeAprBaseline(10_000_000, 0.0005, 10_000_000), 0.1825, 1e-12);
  near(M.feeAprBaseline(0, 0.0005, 10_000_000), 0);
  assert.ok(Number.isNaN(M.feeAprBaseline(100, 0.001, 0)));
});

test('daily fee income: share, haircut, time-in-range, concentration', () => {
  const base = { volume24h: 10_000_000, fee: 0.0005, liquidity: 10_000_000, capital: 10_000, width: 1 };
  // share = 10k/10.01M; daily pool fees = $5,000
  near(M.dailyFeeIncome(base), 5000 * (10_000 / 10_010_000), 1e-9);
  near(M.dailyFeeIncome({ ...base, volumeFactor: 0.5 }), M.dailyFeeIncome(base) / 2, 1e-9);
  near(M.dailyFeeIncome({ ...base, timeInRange: 0.8 }), M.dailyFeeIncome(base) * 0.8, 1e-9);
  const conc = M.dailyFeeIncome({ ...base, width: 0.25 });
  near(conc, M.dailyFeeIncome(base) * M.concentrationFactor(0.25), 1e-9);
  // APR on capital, full range, small position ~= baseline APR
  near(M.feeAprAdjusted(base), 0.1825 * (10_000_000 / 10_010_000), 1e-9);
});

test('break-even days', () => {
  // $10k, price doubles, full range: IL $ = 10000*(sqrt2 - 1.5) = -$857.86
  const il = -M.ilUsd(10_000, 2, 1);
  near(il, 857.864376269049, 1e-6);
  near(M.breakEvenDays(10_000, 2, 1, 10), il / 10, 1e-9);
  assert.equal(M.breakEvenDays(10_000, 1, 1, 10), 0);        // no IL
  assert.equal(M.breakEvenDays(10_000, 2, 1, 0), Infinity);  // no fees
});

test('scenario table: net = fees + IL, moves covered', () => {
  const rows = M.scenarioTable({
    volume24h: 10_000_000, fee: 0.0005, liquidity: 10_000_000,
    capital: 10_000, width: 0.25, horizonDays: 30
  });
  assert.equal(rows.length, 8);
  for (const row of rows) {
    near(row.netVsHodlUsd, row.feesUsd + row.ilUsd, 1e-9);
    assert.ok(row.ilUsd <= 1e-9);
  }
  const flat = rows.find(r => r.move === 0);
  near(flat.ilUsd, 0, 1e-9);
  assert.ok(flat.netVsHodlUsd > 0); // fees only
  const up50 = rows.find(r => r.move === 0.5);
  assert.equal(up50.inRangeAtEnd, false); // +50% exits a +/-25% range
});

test('backtest: flat price earns fees, no IL; LP beats HODL by fees', () => {
  const candles = Array.from({ length: 31 }, (_, i) => ({
    ts: i * 86400000, open: 100, high: 100, low: 100, close: 100, volumeUsd: 1_000_000
  }));
  const bt = M.backtest(candles, {
    capital: 10_000, fee: 0.001, liquidity: 10_000_000, width: 1, days: 30
  });
  assert.equal(bt.days, 30);
  near(bt.priceChangePct, 0);
  near(bt.ilUsd, 0, 1e-9);
  // 30 days * $1M * 0.1% * share(10k/10.01M)
  near(bt.feesUsd, 30 * 1000 * (10_000 / 10_010_000), 1e-9);
  near(bt.netVsHodlUsd, bt.feesUsd, 1e-9);
  assert.equal(bt.daysInRange, 30);
});

test('backtest: price doubles, full range IL matches formula, fees offset part', () => {
  const candles = Array.from({ length: 31 }, (_, i) => {
    const close = 100 * Math.pow(2, i / 30);
    return { ts: i * 86400000, open: close, high: close, low: close, close, volumeUsd: 0 };
  });
  const bt = M.backtest(candles, {
    capital: 10_000, fee: 0.001, liquidity: 10_000_000, width: 1, days: 30
  });
  near(bt.priceChangePct, 1, 1e-9);
  near(bt.ilPct, M.impermanentLoss(2), 1e-9);
  near(bt.feesUsd, 0);
  near(bt.lpValueUsd, 10_000 * Math.SQRT2, 1e-6);
  near(bt.hodlValueUsd, 15_000, 1e-6);
});

test('backtest: out-of-range days earn no fees (concentrated)', () => {
  // Price jumps +50% on day 1 and stays: outside a +/-25% range throughout.
  const candles = [{ ts: 0, close: 100, volumeUsd: 1_000_000 }];
  for (let i = 1; i <= 30; i++) candles.push({ ts: i * 86400000, close: 150, volumeUsd: 1_000_000 });
  const bt = M.backtest(candles, {
    capital: 10_000, fee: 0.001, liquidity: 10_000_000, width: 0.25, days: 30
  });
  near(bt.feesUsd, 0);
  assert.equal(bt.daysInRange, 0);
  assert.ok(bt.netVsHodlUsd < 0);
});

test('risk flags fire on hot volume / thin liquidity / assumed fee', () => {
  const flags = M.riskFlags(
    { liquidity: 50_000, volume24h: 500_000 },
    { aprAdjusted: 5, feeSource: 'assumed-default', width: 0.05 });
  assert.ok(flags.length >= 4);
  assert.ok(flags.some(f => f.level === 'high'));
  const calm = M.riskFlags(
    { liquidity: 50_000_000, volume24h: 5_000_000 },
    { aprAdjusted: 0.2, feeSource: 'name', width: 0.25 });
  assert.equal(calm.length, 0);
});

test('dex family mapping covers the three target DEXes', () => {
  assert.equal(M.dexFamily('raydium'), 'Raydium');
  assert.equal(M.dexFamily('raydium-clmm'), 'Raydium');
  assert.equal(M.dexFamily('orca'), 'Orca');
  assert.equal(M.dexFamily('meteora'), 'Meteora');
  assert.equal(M.dexFamily('meteora-damm-v2'), 'Meteora');
  assert.equal(M.dexFamily('pumpswap'), null);
});

test('backtest concentration override: 1 = conservative fees', () => {
  const candles = Array.from({ length: 31 }, (_, i) => ({
    ts: i * 86400000, close: 100, volumeUsd: 1_000_000
  }));
  const opts = { capital: 10_000, fee: 0.001, liquidity: 10_000_000, width: 0.25, days: 30 };
  const upper = M.backtest(candles, opts);
  const cons = M.backtest(candles, { ...opts, concentration: 1 });
  near(upper.feesUsd, cons.feesUsd * M.concentrationFactor(0.25), 1e-9);
});
