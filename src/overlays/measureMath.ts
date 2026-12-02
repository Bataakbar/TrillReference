import { formatCompactVolume } from '../utils/drawingStorage';
import {
  formatOverlayPriceForSymbol,
  snapOverlayPriceForSymbol,
} from './overlayPriceSnap';
import { getIdxTickSize, isIdxSymbol } from '../../shared/timeframes';

export interface MeasureBarLike {
  timestamp: number;
  volume?: number;
}

export interface MeasureStatsInput {
  startVal: number;
  endVal: number;
  startIndex: number;
  endIndex: number;
  startTimestamp?: number;
  endTimestamp?: number;
  dataList: ReadonlyArray<MeasureBarLike>;
  symbol: string;
  precision: number;
  isCandlePane: boolean;
}

export interface MeasureStats {
  isUp: boolean;
  accentColor: '#2962ff' | '#f23645';
  fillColor: string;
  barDiffSigned: number;
  barDiffAbs: number;
  line1: string;
  line2: string;
  line3: string;
  startPriceLabel: string;
  endPriceLabel: string;
  startDateLabel: string;
  endDateLabel: string;
}

const UNICODE_MINUS = '\u2212';

/**
 * Formats a signed duration in TradingView style (e.g. `34d`, `-43d`, `6h 15m`, `-2h 30m`).
 */
export function formatMeasureDuration(diffMs: number): string {
  if (!Number.isFinite(diffMs) || diffMs === 0) return '';
  const prefix = diffMs < 0 ? '-' : '';
  const absMinutes = Math.round(Math.abs(diffMs) / 60_000);
  if (absMinutes === 0) return '';

  const DAY_MINUTES = 24 * 60;
  if (absMinutes >= DAY_MINUTES) {
    const days = Math.floor(absMinutes / DAY_MINUTES);
    const remHours = Math.floor((absMinutes % DAY_MINUTES) / 60);
    if (days >= 2 || remHours === 0) {
      return `${prefix}${days}d`;
    }
    return `${prefix}1d ${remHours}h`;
  }

  if (absMinutes >= 60) {
    const hours = Math.floor(absMinutes / 60);
    const mins = absMinutes % 60;
    return mins > 0 ? `${prefix}${hours}h ${mins}m` : `${prefix}${hours}h`;
  }

  return `${prefix}${absMinutes}m`;
}

/**
 * Computes signed tick count matching TradingView's Measure first-line trailing number.
 */
export function computeMeasureTicks(
  priceDiff: number,
  basePrice: number,
  symbol: string,
  precision: number,
  isCandlePane: boolean
): number {
  if (!Number.isFinite(priceDiff)) return 0;
  if (isCandlePane && isIdxSymbol(symbol)) {
    const step = getIdxTickSize(basePrice);
    return step > 0 ? Math.round(priceDiff / step) : Math.round(priceDiff);
  }
  const safePrec = Math.max(0, Math.min(6, precision));
  const step = Math.pow(10, -safePrec);
  return Math.round(priceDiff / step);
}

/**
 * Formats an X-axis timestamp pill for the Measure endpoint badges.
 */
export function formatMeasureAxisDate(timestampMs: number | undefined, includeTime: boolean): string {
  if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs)) return '';
  const d = new Date(timestampMs);
  if (Number.isNaN(d.getTime())) return '';

  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  if (includeTime) {
    const day = String(d.getDate()).padStart(2, '0');
    const mon = months[d.getMonth()];
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${day} ${mon} ${hh}:${mm}`;
  }

  const dow = days[d.getDay()];
  const day = d.getDate();
  const mon = months[d.getMonth()];
  const yr = String(d.getFullYear()).slice(-2);
  return `${dow} ${day} ${mon} '${yr}`;
}

function formatSignedValue(absFormatted: string, val: number): string {
  if (val < 0) return `${UNICODE_MINUS}${absFormatted}`;
  return absFormatted;
}

/**
 * Computes TradingView-exact 3-line statistics, colors, and endpoint labels
 * for the transient Measure tool.
 */
export function computeMeasureStats(input: MeasureStatsInput): MeasureStats {
  const {
    startVal,
    endVal,
    startIndex,
    endIndex,
    startTimestamp,
    endTimestamp,
    dataList,
    symbol,
    precision,
    isCandlePane,
  } = input;

  const snappedStart = snapOverlayPriceForSymbol(symbol, startVal, isCandlePane);
  const snappedEnd = snapOverlayPriceForSymbol(symbol, endVal, isCandlePane);
  const priceDiff = snappedEnd - snappedStart;
  const isUp = priceDiff >= 0;

  const pct = snappedStart !== 0 ? (priceDiff / snappedStart) * 100 : 0;
  const ticks = computeMeasureTicks(priceDiff, snappedStart, symbol, precision, isCandlePane);

  const absDiff = Math.abs(priceDiff);
  const absDiffStr =
    isCandlePane && isIdxSymbol(symbol)
      ? Math.round(absDiff).toLocaleString('en-US')
      : absDiff.toLocaleString('en-US', {
          minimumFractionDigits: Math.max(0, Math.min(6, precision)),
          maximumFractionDigits: Math.max(0, Math.min(6, precision)),
        });
  const diffStr = formatSignedValue(absDiffStr, priceDiff);
  const absPctStr = Math.abs(pct).toFixed(2);
  const pctStr = pct < 0 ? `${UNICODE_MINUS}${absPctStr}%` : `${absPctStr}%`;
  const ticksStr = ticks < 0 ? `${UNICODE_MINUS}${Math.abs(ticks)}` : `${ticks}`;
  const line1 = `${diffStr} (${pctStr}) ${ticksStr}`;

  const barDiffSigned = endIndex - startIndex;
  const barDiffAbs = Math.abs(barDiffSigned);
  const startTs =
    typeof startTimestamp === 'number' && Number.isFinite(startTimestamp)
      ? startTimestamp
      : dataList[startIndex]?.timestamp;
  const endTs =
    typeof endTimestamp === 'number' && Number.isFinite(endTimestamp)
      ? endTimestamp
      : dataList[endIndex]?.timestamp;
  const durationMs =
    typeof startTs === 'number' && typeof endTs === 'number' ? endTs - startTs : 0;
  const durationStr = formatMeasureDuration(durationMs);
  const line2 = durationStr ? `${barDiffSigned} bars, ${durationStr}` : `${barDiffSigned} bars`;

  let totalVolume = 0;
  if (dataList.length > 0) {
    const fromIdx = Math.max(0, Math.min(startIndex, endIndex));
    const toIdx = Math.min(dataList.length - 1, Math.max(startIndex, endIndex));
    for (let i = fromIdx; i <= toIdx; i++) {
      const v = dataList[i]?.volume;
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        totalVolume += v;
      }
    }
  }
  const line3 = `Vol ${formatCompactVolume(totalVolume)}`;

  const isIntradayBar =
    dataList.length >= 2 &&
    Math.abs(dataList[1].timestamp - dataList[0].timestamp) < 20 * 60 * 60 * 1000;

  return {
    isUp,
    accentColor: isUp ? '#2962ff' : '#f23645',
    fillColor: isUp ? 'rgba(41, 98, 255, 0.18)' : 'rgba(242, 54, 69, 0.18)',
    barDiffSigned,
    barDiffAbs,
    line1,
    line2,
    line3,
    startPriceLabel: formatOverlayPriceForSymbol(symbol, snappedStart, precision, isCandlePane),
    endPriceLabel: formatOverlayPriceForSymbol(symbol, snappedEnd, precision, isCandlePane),
    startDateLabel: formatMeasureAxisDate(startTs, isIntradayBar),
    endDateLabel: formatMeasureAxisDate(endTs, isIntradayBar),
  };
}
