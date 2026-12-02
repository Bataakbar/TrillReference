import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeMeasureStats,
  computeMeasureTicks,
  formatMeasureDuration,
} from './measureMath';

test('formatMeasureDuration formats daily and intraday forward/backward durations cleanly', () => {
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;

  assert.equal(formatMeasureDuration(34 * DAY), '34d');
  assert.equal(formatMeasureDuration(-43 * DAY), '-43d');
  assert.equal(formatMeasureDuration(6 * HOUR + 15 * MIN), '6h 15m');
  assert.equal(formatMeasureDuration(-(2 * HOUR + 30 * MIN)), '-2h 30m');
  assert.equal(formatMeasureDuration(45 * MIN), '45m');
  assert.equal(formatMeasureDuration(0), '');
});

test('computeMeasureTicks calculates BEI fraksi ticks on IDX stocks and decimal ticks elsewhere', () => {
  // PTRO.JK in 2000..4999 tier -> tick size 10
  assert.equal(computeMeasureTicks(860, 4320, 'PTRO.JK', 0, true), 86);
  assert.equal(computeMeasureTicks(-2200, 4320, 'PTRO.JK', 0, true), -220);
  // US stock AAPL with 2 decimals -> tick 0.01
  assert.equal(computeMeasureTicks(1.5, 225, 'AAPL', 2, true), 150);
});

test('computeMeasureStats produces TradingView 3-line upward, downward, and backward stats', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const baseTs = Date.UTC(2026, 6, 21);
  const bars = Array.from({ length: 45 }, (_, i) => ({
    timestamp: baseTs + i * DAY,
    volume: 100_000_000,
  }));

  // Upward forward (4320 -> 4980, both legal Rp10 ticks)
  const up = computeMeasureStats({
    startVal: 4320,
    endVal: 4980,
    startIndex: 0,
    endIndex: 23,
    dataList: bars,
    symbol: 'PTRO.JK',
    precision: 0,
    isCandlePane: true,
  });
  assert.equal(up.isUp, true);
  assert.equal(up.accentColor, '#2962ff');
  assert.equal(up.line1, '660 (15.28%) 66');
  assert.equal(up.line2, '23 bars, 23d');
  assert.equal(up.line3, 'Vol 2.40B');

  // Downward backward
  const downBack = computeMeasureStats({
    startVal: 4500,
    endVal: 2300,
    startIndex: 30,
    endIndex: 0,
    dataList: bars,
    symbol: 'PTRO.JK',
    precision: 0,
    isCandlePane: true,
  });
  assert.equal(downBack.isUp, false);
  assert.equal(downBack.accentColor, '#f23645');
  assert.equal(downBack.line1, '\u22122,200 (\u221248.89%) \u2212220');
  assert.equal(downBack.line2, '-30 bars, -30d');
  assert.equal(downBack.line3, 'Vol 3.10B');
});
