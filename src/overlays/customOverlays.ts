import { registerFigure, registerOverlay, type DeepPartial, type Overlay, type OverlayStyle } from 'klinecharts';
import { hexWithOpacity, lineDashToKLine } from '../indicators/indicatorModel';
import type { DrawingOverlayStyle, DrawingToolGroup } from '../types/chart';
import {
  computeAlignedThirdPoint,
  computeLinearRegressionChannel,
  computeParallelChannelGeometry,
  resolveBarIndexFromPoint,
} from './parallelChannelMath';
import {
  buildTradingViewYAxisPill,
  detectChartThemeFromStyles,
  formatOverlayPriceForSymbol,
  getActiveDrawingSymbol,
  isLightColorHex,
  pickContrastTextColor,
  resolveNonOverlappingYPositions,
  resolveThemeAwareOverlayColor,
  snapOverlayPriceForSymbol,
} from './overlayPriceSnap';
import { computeMeasureStats, formatMeasureAxisDate } from './measureMath';

export function buildKLineOverlayStyles(style: DrawingOverlayStyle): DeepPartial<OverlayStyle> {
  const dash = lineDashToKLine(style.lineStyle);
  return {
    line: {
      color: style.color,
      size: style.size,
      style: dash.style,
      dashedValue: dash.dashedValue,
    },
    polygon: {
      color: hexWithOpacity(style.color, 16),
      borderColor: style.color,
      borderSize: style.size,
    },
    rect: {
      color: hexWithOpacity(style.color, 16),
      borderColor: style.color,
      borderSize: style.size,
    },
    circle: {
      color: hexWithOpacity(style.color, 16),
      borderColor: style.color,
      borderSize: style.size,
    },
    text: {
      backgroundColor: style.color,
    },
  };
}

function readCustomOverlayLineStyle(
  overlay: Overlay<unknown>,
  chart?: { getStyles?: () => unknown } | null,
  fallbackSize = 1.5
): { color: string; size: number; style: 'solid' | 'dashed'; dashedValue: number[] } {
  const theme = detectChartThemeFromStyles(chart?.getStyles?.());
  const line = overlay.styles?.line;
  const rawColor = typeof line?.color === 'string' ? line.color : undefined;
  const color = resolveThemeAwareOverlayColor(rawColor, theme);
  const size = typeof line?.size === 'number' && Number.isFinite(line.size) ? line.size : fallbackSize;
  const style = line?.style === 'dashed' ? 'dashed' : 'solid';
  const dashedValue = Array.isArray(line?.dashedValue) ? line.dashedValue : [];
  return { color, size, style, dashedValue };
}

export const DRAWING_GROUPS: readonly DrawingToolGroup[] = [
  {
    id: 'lines',
    label: 'Trend Lines',
    tools: [
      { key: 'segment', label: 'Trendline', hint: 'Click start and end points' },
      { key: 'rayLine', label: 'Ray', hint: 'Click origin and direction point' },
      { key: 'infoLine', label: 'Info line', hint: 'Click two points to show price change, %, angle & bars' },
      { key: 'straightLine', label: 'Extended line', hint: 'Click two points to extend both ways' },
      { key: 'trendAngle', label: 'Trend angle', hint: 'Click origin and slope point to measure angle in degrees' },
      { key: 'horizontalStraightLine', label: 'Horizontal line', hint: 'Click price level' },
      { key: 'horizontalRayLine', label: 'Horizontal ray', hint: 'Click start price level' },
      { key: 'horizontalSegment', label: 'Horizontal segment', hint: 'Click start and end on level' },
      { key: 'crossLine', label: 'Crossline', hint: 'Click a point to place infinite horizontal + vertical lines' },
      { key: 'priceLine', label: 'Price line', hint: 'Click to mark price level with tag' },
      { key: 'arrowLine', label: 'Arrow line', hint: 'Click tail and arrowhead points' },
      { key: 'fibonacciLine', label: 'Fib Retracement', hint: 'Click swing start and swing end' },
      { key: 'abcdPattern', label: 'ABCD Pattern', hint: 'Click 4 points: A, B, C, D' },
    ],
  },
  {
    id: 'channels',
    label: 'Channels',
    tools: [
      { key: 'parallelChannel', label: 'Parallel Channel', hint: 'Click start & end of trendline, then drag to set channel width' },
      { key: 'regressionTrend', label: 'Regression Trend', hint: 'Click start bar and end bar to plot OLS linear regression ±2σ channel' },
    ],
  },
  {
    id: 'shapes',
    label: 'Rectangle',
    tools: [
      { key: 'rectZone', label: 'Rectangle (Zone)', hint: 'Click two opposite corners' },
    ],
  },
  {
    id: 'freehand',
    label: 'Brush & Annotations',
    tools: [
      { key: 'plainText', label: 'Text', hint: 'Click anywhere on chart to place editable text' },
      { key: 'simpleAnnotation', label: 'Callout', hint: 'Click anchor point to place callout note' },
      { key: 'flagMark', label: 'Flag mark', hint: 'Click anchor point to place flag marker' },
      { key: 'chartImage', label: 'Image', hint: 'Click point on chart to upload an image' },
      { key: 'brush', label: 'Freehand Brush', hint: 'Click and drag freely on the chart' },
    ],
  },
  {
    id: 'patterns',
    label: 'Positions (Long / Short)',
    tools: [
      { key: 'longPosition', label: 'Long Position (R:R)', hint: 'Click Entry, then Target (TP), then Stop Loss (SL)' },
      { key: 'shortPosition', label: 'Short Position (R:R)', hint: 'Click Entry, then Target (TP below), then Stop Loss (SL above)' },
    ],
  },
  {
    id: 'measure',
    label: 'Measure Tool',
    tools: [
      { key: 'measureRuler', label: 'Price & Bar Ruler', hint: 'Click start and end to measure Δ price, % and bars' },
    ],
  },
];

export function findDrawingTool(key: string | null) {
  if (!key) return null;
  for (const group of DRAWING_GROUPS) {
    const found = group.tools.find((t) => t.key === key);
    if (found) return found;
  }
  return null;
}

function buildEllipsePoints(cx: number, cy: number, rx: number, ry: number, segments = 48) {
  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    pts.push({
      x: cx + rx * Math.cos(theta),
      y: cy + ry * Math.sin(theta),
    });
  }
  return pts;
}

interface CachedAnnotationImage {
  img: HTMLImageElement;
  status: 'loading' | 'loaded' | 'error';
}

const annotationImageCache = new Map<string, CachedAnnotationImage>();

export interface ChartImageExtendData {
  src: string;
  width?: number;
  height?: number;
}

export function readChartImageExtendData(extendData: unknown): ChartImageExtendData {
  if (typeof extendData === 'string') {
    return { src: extendData, width: 200, height: 130 };
  }
  if (extendData && typeof extendData === 'object') {
    const rec = extendData as { src?: unknown; width?: unknown; height?: unknown };
    const src = typeof rec.src === 'string' ? rec.src : '';
    const width =
      typeof rec.width === 'number' && Number.isFinite(rec.width)
        ? Math.max(40, Math.min(1200, rec.width))
        : 200;
    const height =
      typeof rec.height === 'number' && Number.isFinite(rec.height)
        ? Math.max(40, Math.min(900, rec.height))
        : 130;
    return { src, width, height };
  }
  return { src: '', width: 200, height: 130 };
}

interface ChartImageBoxAttrs {
  x: number;
  y: number;
  width: number;
  height: number;
  src: string;
  borderColor: string;
  borderSize: number;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

interface FreehandStrokeAttrs {
  coordinates: Array<{ x: number; y: number }>;
  color: string;
  size: number;
  style: 'solid' | 'dashed';
  dashedValue: number[];
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return (px - x1) * (px - x1) + (py - y1) * (py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return (px - projX) * (px - projX) + (py - projY) * (py - projY);
}

export function registerCustomOverlays(): void {
  // Custom smooth freehand stroke figure with generous hit-testing
  registerFigure<FreehandStrokeAttrs>({
    name: 'freehandStroke',
    checkEventOn: (coordinate, attrs) => {
      const pts = attrs.coordinates;
      if (!pts || pts.length === 0) return false;
      const hitRadius = Math.max(11, attrs.size / 2 + 8);
      const hitRadiusSq = hitRadius * hitRadius;
      if (pts.length === 1) {
        const dx = coordinate.x - pts[0].x;
        const dy = coordinate.y - pts[0].y;
        return dx * dx + dy * dy <= hitRadiusSq;
      }
      for (let i = 0; i < pts.length - 1; i++) {
        if (
          pointToSegmentDistSq(
            coordinate.x,
            coordinate.y,
            pts[i].x,
            pts[i].y,
            pts[i + 1].x,
            pts[i + 1].y
          ) <= hitRadiusSq
        ) {
          return true;
        }
      }
      return false;
    },
    draw: (ctx, attrs) => {
      const pts = attrs.coordinates;
      if (!pts || pts.length < 2) return;
      ctx.save();
      ctx.strokeStyle = attrs.color;
      ctx.lineWidth = Math.max(1, attrs.size);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.setLineDash(attrs.style === 'dashed' ? attrs.dashedValue : []);

      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      if (pts.length === 2) {
        ctx.lineTo(pts[1].x, pts[1].y);
      } else {
        for (let i = 1; i < pts.length - 1; i++) {
          const midX = (pts[i].x + pts[i + 1].x) / 2;
          const midY = (pts[i].y + pts[i + 1].y) / 2;
          ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
        }
        const last = pts[pts.length - 1];
        ctx.lineTo(last.x, last.y);
      }
      ctx.stroke();
      ctx.restore();
    },
  });

  // Custom canvas figure for Image annotations
  registerFigure<ChartImageBoxAttrs>({
    name: 'chartImageBox',
    checkEventOn: (coordinate, attrs) =>
      coordinate.x >= attrs.x &&
      coordinate.x <= attrs.x + attrs.width &&
      coordinate.y >= attrs.y &&
      coordinate.y <= attrs.y + attrs.height,
    draw: (ctx, attrs) => {
      const { x, y, width, height, src, borderColor, borderSize } = attrs;
      ctx.save();
      drawRoundedRectPath(ctx, x, y, width, height, 6);
      ctx.fillStyle = '#131722';
      ctx.fill();

      const entry = src ? annotationImageCache.get(src) : undefined;
      if (entry && entry.status === 'loaded' && entry.img.naturalWidth > 0) {
        ctx.save();
        drawRoundedRectPath(ctx, x + 1.5, y + 1.5, width - 3, height - 3, 5);
        ctx.clip();
        ctx.drawImage(entry.img, x + 1.5, y + 1.5, width - 3, height - 3);
        ctx.restore();
      } else {
        ctx.fillStyle = '#94a3b8';
        ctx.font = '500 12px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const label = !src
          ? 'Image (empty)'
          : entry?.status === 'error'
            ? 'Image failed to load'
            : 'Loading image...';
        ctx.fillText(label, x + width / 2, y + height / 2, width - 16);
      }

      drawRoundedRectPath(ctx, x, y, width, height, 6);
      ctx.strokeStyle = borderColor;
      ctx.lineWidth = Math.max(1, borderSize);
      ctx.stroke();
      ctx.restore();
    },
  });

  // Custom 3-line floating badge for TradingView-style Measure tool
  registerFigure<{
    centerX: number;
    anchorTopY: number;
    anchorBottomY: number;
    boundingWidth: number;
    boundingHeight: number;
    placeAbove: boolean;
    backgroundColor: string;
    lines: string[];
  }>({
    name: 'measureLabelBox',
    checkEventOn: () => false,
    draw: (ctx, attrs) => {
      const {
        centerX,
        anchorTopY,
        anchorBottomY,
        boundingWidth,
        boundingHeight,
        placeAbove,
        backgroundColor,
        lines,
      } = attrs;
      if (!lines || lines.length === 0) return;

      ctx.save();
      ctx.font = '500 11px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif';
      const padX = 10;
      const padY = 6;
      const lineHeight = 16;
      let maxTextW = 0;
      for (const line of lines) {
        maxTextW = Math.max(maxTextW, ctx.measureText(line).width);
      }
      const boxW = Math.ceil(maxTextW + padX * 2);
      const boxH = lines.length * lineHeight + padY * 2;
      const gap = 8;

      let boxY = placeAbove ? anchorTopY - gap - boxH : anchorBottomY + gap;
      if (placeAbove && boxY < 4) {
        boxY = Math.min(Math.max(4, boundingHeight - boxH - 4), anchorBottomY + gap);
      } else if (!placeAbove && boxY + boxH > boundingHeight - 4) {
        boxY = Math.max(4, anchorTopY - gap - boxH);
      }

      const boxX = Math.max(6, Math.min(Math.max(6, boundingWidth - boxW - 6), centerX - boxW / 2));

      drawRoundedRectPath(ctx, boxX, boxY, boxW, boxH, 6);
      ctx.fillStyle = backgroundColor;
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      lines.forEach((line, idx) => {
        const textY = boxY + padY + lineHeight * idx + lineHeight / 2;
        ctx.fillText(line, boxX + boxW / 2, textY);
      });
      ctx.restore();
    },
  });

  // 0. TradingView Parallel Channel (Bounded & Right-Extended)
  // Step 1: P1, Step 2: P2 (finite trendline segment), Step 3: P3 (parallel offset with shaded fill + dashed 50% midline)
  const registerParallelChannelOverlay = (name: string, extendRight: boolean) => {
    registerOverlay({
      name,
      totalStep: 4,
      needDefaultPointFigure: true,
      needDefaultXAxisFigure: true,
      needDefaultYAxisFigure: false,
      performEventMoveForDrawing: ({ currentStep, points, performPoint }) => {
        if (currentStep === 3 && points.length >= 2) {
          points[2] = computeAlignedThirdPoint(points[0], points[1], performPoint);
        }
      },
      performEventPressedMove: ({ points, performPointIndex, performPoint }) => {
        if (performPointIndex === 2 && points.length >= 2) {
          points[2] = computeAlignedThirdPoint(points[0], points[1], performPoint);
        }
      },
      createPointFigures: ({ chart, overlay, coordinates, bounding }) => {
        const ls = readCustomOverlayLineStyle(overlay, chart, 1.5);
        if (coordinates.length === 2) {
          return [
            {
              type: 'line',
              attrs: { coordinates: [coordinates[0], coordinates[1]] },
              styles: { color: ls.color, size: ls.size, style: ls.style, dashedValue: ls.dashedValue },
            },
          ];
        }
        if (coordinates.length === 3) {
          const geom = computeParallelChannelGeometry(
            coordinates[0],
            coordinates[1],
            coordinates[2],
            { extendRight, boundingWidth: bounding.width }
          );
          return [
            {
              type: 'polygon',
              attrs: { coordinates: geom.fillPolygon },
              styles: {
                style: 'fill',
                color: hexWithOpacity(ls.color, 16),
              },
            },
            {
              type: 'line',
              attrs: { coordinates: geom.baseLine },
              styles: { color: ls.color, size: ls.size, style: ls.style, dashedValue: ls.dashedValue },
            },
            {
              type: 'line',
              attrs: { coordinates: geom.oppositeLine },
              styles: { color: ls.color, size: ls.size, style: ls.style, dashedValue: ls.dashedValue },
            },
            {
              type: 'line',
              ignoreEvent: true,
              attrs: { coordinates: geom.midLine },
              styles: {
                style: 'dashed',
                dashedValue: [5, 4],
                color: ls.color,
                size: Math.max(1, ls.size - 0.5),
              },
            },
          ];
        }
        return [];
      },
    });
  };

  registerParallelChannelOverlay('parallelChannel', false);
  registerParallelChannelOverlay('extendedParallelChannel', true);

  // 0.1 TradingView Regression Trend (OLS Linear Regression + Upper +2σ Red / Lower -2σ Blue Zones + Pearson r)
  registerOverlay({
    name: 'regressionTrend',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    performEventPressedMove: ({ points, performPointIndex, performPoint }) => {
      // Keep timestamp synchronized when dragging an anchor handle horizontally
      if (points[performPointIndex]) {
        points[performPointIndex] = {
          ...(typeof performPoint.timestamp === 'number'
            ? { timestamp: performPoint.timestamp }
            : {}),
          ...(typeof performPoint.dataIndex === 'number'
            ? { dataIndex: performPoint.dataIndex }
            : {}),
          ...(typeof performPoint.value === 'number' ? { value: performPoint.value } : {}),
        };
      }
    },
    createPointFigures: ({ chart, overlay, coordinates, bounding, xAxis, yAxis }) => {
      if (coordinates.length < 2 || overlay.points.length < 2 || !xAxis || !yAxis) {
        return [];
      }

      const dataList = chart.getDataList();
      if (!dataList || dataList.length < 2) return [];

      const timestamps = dataList.map((bar) => bar.timestamp);
      const rawIdxA = resolveBarIndexFromPoint(timestamps, overlay.points[0]);
      const rawIdxB = resolveBarIndexFromPoint(timestamps, overlay.points[1]);
      if (rawIdxA === null || rawIdxB === null) return [];

      let idxA = rawIdxA;
      let idxB = rawIdxB;
      if (idxA === idxB) {
        // Ensure at least a 2-bar regression span if both clicks land on the same bar
        if (idxB < dataList.length - 1) {
          idxB = idxA + 1;
        } else {
          idxA = Math.max(0, idxB - 1);
        }
      }

      const closes = dataList.map((bar) => bar.close);
      const reg = computeLinearRegressionChannel(closes, idxA, idxB, 2);
      if (!reg) return [];

      const xStart = xAxis.convertToPixel(reg.startIndex);
      const xEnd = xAxis.convertToPixel(reg.endIndex);

      // Safe price -> pixel conversion (protects logarithmic Y-axis against <= 0 prices)
      const safeToY = (price: number): number => {
        const y = yAxis.convertToPixel(price);
        if (Number.isFinite(y)) return y;
        const clamped = yAxis.convertToPixel(Math.max(0.0001, price));
        return Number.isFinite(clamped) ? clamped : bounding.height;
      };

      const yUpperStart = safeToY(reg.upperStart);
      const yUpperEnd = safeToY(reg.upperEnd);
      const yMidStart = safeToY(reg.midStart);
      const yMidEnd = safeToY(reg.midEnd);
      const yLowerStart = safeToY(reg.lowerStart);
      const yLowerEnd = safeToY(reg.lowerEnd);

      // Snap BOTH anchor points & default handle coordinates cleanly onto the OLS centerline
      // so the blue control dots and Y-axis price tags NEVER float detached from the channel!
      const isForward = rawIdxA <= rawIdxB;
      const startPtIdx = isForward ? 0 : 1;
      const endPtIdx = isForward ? 1 : 0;

      overlay.points[startPtIdx].dataIndex = reg.startIndex;
      overlay.points[startPtIdx].timestamp = dataList[reg.startIndex].timestamp;
      overlay.points[startPtIdx].value = reg.midStart;

      overlay.points[endPtIdx].dataIndex = reg.endIndex;
      overlay.points[endPtIdx].timestamp = dataList[reg.endIndex].timestamp;
      overlay.points[endPtIdx].value = reg.midEnd;

      coordinates[startPtIdx].x = xStart;
      coordinates[startPtIdx].y = yMidStart;
      coordinates[endPtIdx].x = xEnd;
      coordinates[endPtIdx].y = yMidEnd;

      const pUpperStart = { x: xStart, y: yUpperStart };
      const pUpperEnd = { x: xEnd, y: yUpperEnd };
      const pMidStart = { x: xStart, y: yMidStart };
      const pMidEnd = { x: xEnd, y: yMidEnd };
      const pLowerStart = { x: xStart, y: yLowerStart };
      const pLowerEnd = { x: xEnd, y: yLowerEnd };

      const ls = readCustomOverlayLineStyle(overlay, chart, 1.5);
      // Keep Pearson r badge readable inside the candle pane viewport
      const labelX = Math.max(8, Math.min(bounding.width - 76, xStart + 6));
      const labelY = Math.max(16, Math.min(bounding.height - 16, yLowerStart + 14));

      return [
        // Upper +2σ translucent red/rose half (TradingView Regression Trend upper zone)
        {
          type: 'polygon',
          attrs: { coordinates: [pUpperStart, pUpperEnd, pMidEnd, pMidStart] },
          styles: {
            style: 'fill',
            color: 'rgba(239, 83, 80, 0.14)',
          },
        },
        // Lower -2σ translucent neutral/white half
        {
          type: 'polygon',
          attrs: { coordinates: [pMidStart, pMidEnd, pLowerEnd, pLowerStart] },
          styles: {
            style: 'fill',
            color: hexWithOpacity(ls.color, 14),
          },
        },
        // Upper +2σ boundary
        {
          type: 'line',
          attrs: { coordinates: [pUpperStart, pUpperEnd] },
          styles: { color: '#ef5350', size: ls.size },
        },
        // Lower -2σ boundary
        {
          type: 'line',
          attrs: { coordinates: [pLowerStart, pLowerEnd] },
          styles: { color: ls.color, size: ls.size },
        },
        // OLS Linear Regression Center Line (basis)
        {
          type: 'line',
          attrs: { coordinates: [pMidStart, pMidEnd] },
          styles: {
            style: 'dashed',
            dashedValue: [5, 4],
            color: ls.color,
            size: ls.size,
          },
        },
        // Pearson correlation coefficient (r) badge
        {
          type: 'text',
          ignoreEvent: true,
          attrs: {
            x: labelX,
            y: labelY,
            text: `r = ${reg.pearsonR.toFixed(2)}`,
            align: 'left',
            baseline: 'middle',
          },
          styles: {
            color: '#e2e8f0',
            backgroundColor: 'rgba(19, 23, 34, 0.86)',
            borderColor: ls.color,
            borderSize: 1,
            paddingLeft: 6,
            paddingRight: 6,
            paddingTop: 2,
            paddingBottom: 2,
            borderRadius: 3,
            size: 11,
            family: '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif',
          },
        },
      ];
    },
  });

  // 0a. TradingView Info Line (Trendline + floating Δ price, Δ %, angle & bars box)
  registerOverlay({
    name: 'infoLine',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ chart, coordinates, overlay }) => {
      if (coordinates.length === 2 && overlay.points.length >= 2) {
        const ls = readCustomOverlayLineStyle(overlay, chart, 1.5);
        const [c1, c2] = coordinates;
        const [p1, p2] = overlay.points;
        const v1 = p1.value ?? 0;
        const v2 = p2.value ?? 0;
        const diff = v2 - v1;
        const pct = v1 !== 0 ? (diff / v1) * 100 : 0;
        const bars = Math.abs((p2.dataIndex ?? 0) - (p1.dataIndex ?? 0));
        const angleDeg = (-Math.atan2(c2.y - c1.y, c2.x - c1.x) * 180) / Math.PI;
        const sign = diff >= 0 ? '+' : '';
        const text = `${sign}${diff.toFixed(2)} (${sign}${pct.toFixed(2)}%) · ${bars} bars · ${angleDeg.toFixed(1)}°`;
        return [
          {
            type: 'line',
            attrs: { coordinates: [c1, c2] },
            styles: { color: ls.color, size: ls.size, style: ls.style, dashedValue: ls.dashedValue },
          },
          {
            type: 'text',
            ignoreEvent: true,
            attrs: {
              x: (c1.x + c2.x) / 2,
              y: (c1.y + c2.y) / 2 - 14,
              text,
              align: 'center',
              baseline: 'middle',
            },
            styles: {
              color: '#ffffff',
              backgroundColor: '#1e222d',
              borderColor: ls.color,
              borderSize: 1,
              paddingLeft: 7,
              paddingRight: 7,
              paddingTop: 4,
              paddingBottom: 4,
              borderRadius: 4,
              size: 11,
              family: '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif',
            },
          },
        ];
      }
      return [];
    },
  });

  // 0b. TradingView Trend Angle (Diagonal + Horizontal Base + Angle Arc + Degree Label)
  registerOverlay({
    name: 'trendAngle',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ chart, coordinates, overlay }) => {
      if (coordinates.length === 2) {
        const ls = readCustomOverlayLineStyle(overlay, chart, 1.5);
        const [c1, c2] = coordinates;
        const dx = c2.x - c1.x;
        const dy = c2.y - c1.y;
        const dist = Math.hypot(dx, dy);
        const angleRad = Math.atan2(-dy, dx);
        const angleDeg = (angleRad * 180) / Math.PI;
        const baseLen = Math.max(Math.min(dist, 90), 48);
        const dir = dx >= 0 ? 1 : -1;
        const arcRadius = Math.min(34, baseLen * 0.55);

        const arcPts: Array<{ x: number; y: number }> = [];
        const startA = dx >= 0 ? 0 : Math.PI;
        const endA = Math.atan2(dy, dx);
        const steps = 16;
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          let delta = endA - startA;
          if (delta > Math.PI) delta -= Math.PI * 2;
          if (delta < -Math.PI) delta += Math.PI * 2;
          const a = startA + delta * t;
          arcPts.push({
            x: c1.x + Math.cos(a) * arcRadius,
            y: c1.y + Math.sin(a) * arcRadius,
          });
        }

        return [
          {
            type: 'line',
            attrs: { coordinates: [c1, c2] },
            styles: { color: ls.color, size: ls.size, style: ls.style, dashedValue: ls.dashedValue },
          },
          {
            type: 'line',
            attrs: {
              coordinates: [c1, { x: c1.x + baseLen * dir, y: c1.y }],
            },
            styles: { style: 'dashed', dashedValue: [4, 3], color: '#787b86', size: 1 },
          },
          {
            type: 'line',
            attrs: { coordinates: arcPts },
            styles: { color: ls.color, size: 1 },
          },
          {
            type: 'text',
            ignoreEvent: true,
            attrs: {
              x: c1.x + (arcRadius + 16) * dir,
              y: c1.y + (dy < 0 ? -12 : 12),
              text: `${angleDeg.toFixed(1)}°`,
              align: dir > 0 ? 'left' : 'right',
              baseline: 'middle',
            },
            styles: {
              color: '#ffffff',
              backgroundColor: '#1e222d',
              borderColor: ls.color,
              borderSize: 1,
              paddingLeft: 6,
              paddingRight: 6,
              paddingTop: 3,
              paddingBottom: 3,
              borderRadius: 3,
              size: 11,
              family: '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif',
            },
          },
        ];
      }
      return [];
    },
  });

function resolveOverlaySymbolAndCandleFlag(
  chart: { getSymbol: () => { ticker?: string; pricePrecision?: number } | null },
  overlay: Overlay<unknown>,
  yAxis: { isInCandle?: () => boolean } | null | undefined
): { symbol: string; precision: number; isCandlePane: boolean } {
  const symInfo = chart.getSymbol();
  const symbol = symInfo?.ticker ?? getActiveDrawingSymbol();
  const isCandlePane = yAxis?.isInCandle?.() ?? overlay.paneId === 'candle_pane';
  const precision = isCandlePane ? symInfo?.pricePrecision ?? 2 : 2;
  return { symbol, precision, isCandlePane };
}

function resolveSnappedY(
  yAxis: { convertToPixel: (val: number) => number } | null | undefined,
  fallbackY: number,
  symbol: string,
  rawValue: number | undefined,
  isCandlePane: boolean
): { value: number; y: number } {
  const raw = typeof rawValue === 'number' && Number.isFinite(rawValue) ? rawValue : 0;
  const value = snapOverlayPriceForSymbol(symbol, raw, isCandlePane);
  const y =
    yAxis && typeof rawValue === 'number' && Number.isFinite(rawValue)
      ? yAxis.convertToPixel(value)
      : fallbackY;
  return { value, y: Number.isFinite(y) ? y : fallbackY };
}

function createSnappedYAxisFigures(params: {
  chart: {
    getSymbol: () => { ticker?: string; pricePrecision?: number } | null;
    getStyles?: () => unknown;
  };
  coordinates: ReadonlyArray<{ x: number; y: number }>;
  overlay: Overlay<unknown>;
  bounding: { width: number; height: number };
  yAxis: { convertToPixel: (val: number) => number; isInCandle?: () => boolean; isFromZero?: () => boolean } | null | undefined;
}) {
  const { chart, coordinates, overlay, bounding, yAxis } = params;
  if (coordinates.length < 1) return [];
  const ls = readCustomOverlayLineStyle(overlay, chart, 1.5);
  const { symbol, precision, isCandlePane } = resolveOverlaySymbolAndCandleFlag(
    chart,
    overlay,
    yAxis
  );
  const { value, y } = resolveSnappedY(
    yAxis,
    coordinates[0].y,
    symbol,
    overlay.points[0]?.value,
    isCandlePane
  );
  const pill = buildTradingViewYAxisPill({
    boundingWidth: bounding.width,
    boundingHeight: bounding.height,
    isFromZero: yAxis?.isFromZero?.() ?? true,
    y,
    text: formatOverlayPriceForSymbol(symbol, value, precision, isCandlePane),
    color: ls.color,
  });
  return pill ? [pill] : [];
}

function snapPrimaryPointValue(
  points: Array<{ value?: number }>,
  performPoint: { value?: number },
  syncSecondPoint = false
): void {
  if (points[0] && typeof performPoint.value === 'number') {
    const snapped = snapOverlayPriceForSymbol(getActiveDrawingSymbol(), performPoint.value);
    points[0].value = snapped;
    if (syncSecondPoint && points[1]) {
      points[1].value = snapped;
    }
  }
}

function linearYAtX(
  c0: { x: number; y: number },
  c1: { x: number; y: number },
  targetX: number
): number {
  const dx = c1.x - c0.x;
  if (dx === 0) return c0.y;
  return c0.y + ((c1.y - c0.y) / dx) * (targetX - c0.x);
}

  // 0c. TradingView Crossline (Infinite Horizontal + Vertical Cross anchored at 1 point)
  registerOverlay({
    name: 'crossLine',
    totalStep: 2,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    performEventMoveForDrawing: ({ points, performPoint }) =>
      snapPrimaryPointValue(points, performPoint),
    performEventPressedMove: ({ points, performPoint }) =>
      snapPrimaryPointValue(points, performPoint),
    createPointFigures: ({ chart, coordinates, overlay, bounding, yAxis }) => {
      if (coordinates.length !== 1) return [];
      const ls = readCustomOverlayLineStyle(overlay, chart, 1.5);
      const c = coordinates[0];
      const { symbol, isCandlePane } = resolveOverlaySymbolAndCandleFlag(chart, overlay, yAxis);
      const { y } = resolveSnappedY(yAxis, c.y, symbol, overlay.points[0]?.value, isCandlePane);
      const styles = {
        color: ls.color,
        size: ls.size,
        style: ls.style,
        dashedValue: ls.dashedValue,
      };
      return [
        { type: 'line', attrs: { coordinates: [{ x: 0, y }, { x: bounding.width, y }] }, styles },
        { type: 'line', attrs: { coordinates: [{ x: c.x, y: 0 }, { x: c.x, y: bounding.height }] }, styles },
      ];
    },
    createYAxisFigures: createSnappedYAxisFigures,
  });

  // 0d. TradingView Horizontal Ray (1-click anchor extending right + BEI-snapped Y-axis pill)
  registerOverlay({
    name: 'horizontalRayLine',
    totalStep: 2,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    performEventMoveForDrawing: ({ points, performPoint }) =>
      snapPrimaryPointValue(points, performPoint),
    performEventPressedMove: ({ points, performPoint }) =>
      snapPrimaryPointValue(points, performPoint, true),
    createPointFigures: ({ chart, coordinates, overlay, bounding, yAxis }) => {
      if (coordinates.length < 1) return [];
      const ls = readCustomOverlayLineStyle(overlay, chart, 1.5);
      const c0 = coordinates[0];
      const { symbol, isCandlePane } = resolveOverlaySymbolAndCandleFlag(chart, overlay, yAxis);
      const { y } = resolveSnappedY(yAxis, c0.y, symbol, overlay.points[0]?.value, isCandlePane);
      return [
        {
          type: 'line',
          attrs: { coordinates: [{ x: c0.x, y }, { x: bounding.width, y }] },
          styles: { color: ls.color, size: ls.size, style: ls.style, dashedValue: ls.dashedValue },
        },
      ];
    },
    createYAxisFigures: createSnappedYAxisFigures,
  });

  // 0e. TradingView-snapped Price Line (horizontal ray + on-chart & Y-axis BEI-snapped price badge)
  registerOverlay({
    name: 'priceLine',
    totalStep: 2,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    performEventMoveForDrawing: ({ points, performPoint }) =>
      snapPrimaryPointValue(points, performPoint),
    performEventPressedMove: ({ points, performPoint }) =>
      snapPrimaryPointValue(points, performPoint),
    createPointFigures: ({ chart, coordinates, overlay, bounding, yAxis }) => {
      if (coordinates.length < 1) return [];
      const ls = readCustomOverlayLineStyle(overlay, chart, 1.5);
      const c0 = coordinates[0];
      const { symbol, precision, isCandlePane } = resolveOverlaySymbolAndCandleFlag(
        chart,
        overlay,
        yAxis
      );
      const { value, y } = resolveSnappedY(
        yAxis,
        c0.y,
        symbol,
        overlay.points[0]?.value,
        isCandlePane
      );
      const text = formatOverlayPriceForSymbol(symbol, value, precision, isCandlePane);
      const needsBorder = isLightColorHex(ls.color);
      return [
        {
          type: 'line',
          attrs: { coordinates: [{ x: c0.x, y }, { x: bounding.width, y }] },
          styles: { color: ls.color, size: ls.size, style: ls.style, dashedValue: ls.dashedValue },
        },
        {
          type: 'text',
          ignoreEvent: true,
          attrs: { x: c0.x + 6, y: y - 4, text, baseline: 'bottom' },
          styles: {
            style: needsBorder ? 'stroke_fill' : 'fill',
            color: pickContrastTextColor(ls.color),
            backgroundColor: ls.color,
            ...(needsBorder ? { borderColor: 'rgba(15, 23, 42, 0.28)', borderSize: 1 } : {}),
            paddingLeft: 5,
            paddingRight: 5,
            paddingTop: 2,
            paddingBottom: 2,
            borderRadius: 2,
            size: 11,
            family: '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif',
          },
        },
      ];
    },
    createYAxisFigures: createSnappedYAxisFigures,
  });

  // 0f. Horizontal Line (infinite across chart, snapped to IDX fraksi + Y-axis pill, no X-axis anchor date)
  registerOverlay({
    name: 'horizontalStraightLine',
    totalStep: 2,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    performEventMoveForDrawing: ({ points, performPoint }) =>
      snapPrimaryPointValue(points, performPoint),
    performEventPressedMove: ({ points, performPoint }) =>
      snapPrimaryPointValue(points, performPoint),
    createPointFigures: ({ chart, coordinates, overlay, bounding, yAxis }) => {
      if (coordinates.length < 1) return [];
      const ls = readCustomOverlayLineStyle(overlay, chart, 1.5);
      const { symbol, isCandlePane } = resolveOverlaySymbolAndCandleFlag(chart, overlay, yAxis);
      const { y } = resolveSnappedY(
        yAxis,
        coordinates[0].y,
        symbol,
        overlay.points[0]?.value,
        isCandlePane
      );
      return [
        {
          type: 'line',
          attrs: { coordinates: [{ x: 0, y }, { x: bounding.width, y }] },
          styles: { color: ls.color, size: ls.size, style: ls.style, dashedValue: ls.dashedValue },
        },
      ];
    },
    createYAxisFigures: createSnappedYAxisFigures,
  });

  // 0g. Horizontal Segment (2-click level segment, snapped to IDX fraksi + Y-axis pill)
  registerOverlay({
    name: 'horizontalSegment',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    performEventMoveForDrawing: ({ currentStep, points, performPoint }) => {
      if (typeof performPoint.value !== 'number') return;
      const snapped = snapOverlayPriceForSymbol(getActiveDrawingSymbol(), performPoint.value);
      if (currentStep === 2 && points[0]) {
        points[0].value = snapped;
      } else if (currentStep >= 3 && points[0] && points[1]) {
        points[0].value = snapped;
        points[1].value = snapped;
      }
    },
    performEventPressedMove: ({ points, performPoint }) =>
      snapPrimaryPointValue(points, performPoint, true),
    createPointFigures: ({ chart, coordinates, overlay, yAxis }) => {
      if (coordinates.length < 2) return [];
      const ls = readCustomOverlayLineStyle(overlay, chart, 1.5);
      const { symbol, isCandlePane } = resolveOverlaySymbolAndCandleFlag(chart, overlay, yAxis);
      const { y } = resolveSnappedY(
        yAxis,
        coordinates[0].y,
        symbol,
        overlay.points[0]?.value,
        isCandlePane
      );
      return [
        {
          type: 'line',
          attrs: { coordinates: [{ x: coordinates[0].x, y }, { x: coordinates[1].x, y }] },
          styles: { color: ls.color, size: ls.size, style: ls.style, dashedValue: ls.dashedValue },
        },
      ];
    },
    createYAxisFigures: createSnappedYAxisFigures,
  });

  // 0h. Trendline (TradingView parity: X-axis anchor dates when selected, NO Y-axis box/raw decimals)
  registerOverlay({
    name: 'segment',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ chart, coordinates, overlay }) => {
      if (coordinates.length !== 2) return [];
      const ls = readCustomOverlayLineStyle(overlay, chart, 1.5);
      return [
        {
          type: 'line',
          attrs: { coordinates },
          styles: { color: ls.color, size: ls.size, style: ls.style, dashedValue: ls.dashedValue },
        },
      ];
    },
  });

  // 0i. Ray (TradingView parity: no Y-axis selection clutter)
  registerOverlay({
    name: 'rayLine',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ chart, coordinates, overlay, bounding }) => {
      if (coordinates.length !== 2) return [];
      const ls = readCustomOverlayLineStyle(overlay, chart, 1.5);
      const [c0, c1] = coordinates;
      let endCoord = c1;
      if (c0.x === c1.x && c0.y !== c1.y) {
        endCoord = { x: c0.x, y: c0.y < c1.y ? bounding.height : 0 };
      } else if (c0.x > c1.x) {
        endCoord = { x: 0, y: linearYAtX(c0, c1, 0) };
      } else if (c0.x < c1.x) {
        endCoord = { x: bounding.width, y: linearYAtX(c0, c1, bounding.width) };
      }
      return [
        {
          type: 'line',
          attrs: { coordinates: [c0, endCoord] },
          styles: { color: ls.color, size: ls.size, style: ls.style, dashedValue: ls.dashedValue },
        },
      ];
    },
  });

  // 0j. Extended Line (TradingView parity: no Y-axis selection clutter)
  registerOverlay({
    name: 'straightLine',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ chart, coordinates, overlay, bounding }) => {
      if (coordinates.length !== 2) return [];
      const ls = readCustomOverlayLineStyle(overlay, chart, 1.5);
      const [c0, c1] = coordinates;
      const lineCoords =
        c0.x === c1.x
          ? [
              { x: c0.x, y: 0 },
              { x: c0.x, y: bounding.height },
            ]
          : [
              { x: 0, y: linearYAtX(c0, c1, 0) },
              { x: bounding.width, y: linearYAtX(c0, c1, bounding.width) },
            ];
      return [
        {
          type: 'line',
          attrs: { coordinates: lineCoords },
          styles: { color: ls.color, size: ls.size, style: ls.style, dashedValue: ls.dashedValue },
        },
      ];
    },
  });

  // 0k. Fib Retracement (IDX tick-snapped price labels, X-axis dates only on select)
  registerOverlay({
    name: 'fibonacciLine',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ chart, coordinates, bounding, overlay, yAxis }) => {
      const points = overlay.points;
      if (coordinates.length < 2) return [];
      const v0 = points[0]?.value;
      const v1 = points[1]?.value;
      if (typeof v0 !== 'number' || typeof v1 !== 'number') return [];
      const ls = readCustomOverlayLineStyle(overlay, chart, 1);
      const { symbol, precision, isCandlePane } = resolveOverlaySymbolAndCandleFlag(
        chart,
        overlay,
        yAxis
      );
      const percents = [1, 0.786, 0.618, 0.5, 0.382, 0.236, 0];
      const yDif = coordinates[0].y - coordinates[1].y;
      const valueDif = v0 - v1;
      const lines: Array<{ coordinates: Array<{ x: number; y: number }> }> = [];
      const texts: Array<{ x: number; y: number; text: string; baseline: 'bottom' }> = [];
      for (const percent of percents) {
        const y = coordinates[1].y + yDif * percent;
        const priceText = formatOverlayPriceForSymbol(
          symbol,
          v1 + valueDif * percent,
          precision,
          isCandlePane
        );
        lines.push({
          coordinates: [
            { x: 0, y },
            { x: bounding.width, y },
          ],
        });
        texts.push({
          x: 6,
          y: y - 2,
          text: `${priceText} (${(percent * 100).toFixed(1)}%)`,
          baseline: 'bottom',
        });
      }
      return [
        {
          type: 'line',
          attrs: lines,
          styles: { color: ls.color, size: ls.size, style: ls.style, dashedValue: ls.dashedValue },
        },
        {
          type: 'text',
          ignoreEvent: true,
          attrs: texts,
          styles: {
            color: ls.color,
            backgroundColor: 'transparent',
            size: 11,
            family: '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif',
          },
        },
      ];
    },
  });

  // 1. Rectangle (Supply / Demand Zone)
  registerOverlay({
    name: 'rectZone',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ chart, coordinates, overlay }) => {
      if (coordinates.length === 2) {
        const ls = readCustomOverlayLineStyle(overlay, chart, 1.5);
        const x = Math.min(coordinates[0].x, coordinates[1].x);
        const y = Math.min(coordinates[0].y, coordinates[1].y);
        const width = Math.abs(coordinates[1].x - coordinates[0].x);
        const height = Math.abs(coordinates[1].y - coordinates[0].y);
        return [
          {
            type: 'rect',
            attrs: { x, y, width, height },
            styles: {
              style: 'stroke_fill',
              color: hexWithOpacity(ls.color, 16),
              borderColor: ls.color,
              borderSize: ls.size,
            },
          },
        ];
      }
      return [];
    },
  });

  // 2. Circle
  registerOverlay({
    name: 'circleShape',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ chart, coordinates, overlay }) => {
      if (coordinates.length === 2) {
        const ls = readCustomOverlayLineStyle(overlay, chart, 1.5);
        const dx = coordinates[1].x - coordinates[0].x;
        const dy = coordinates[1].y - coordinates[0].y;
        const r = Math.hypot(dx, dy);
        return [
          {
            type: 'circle',
            attrs: { x: coordinates[0].x, y: coordinates[0].y, r },
            styles: {
              style: 'stroke_fill',
              color: hexWithOpacity(ls.color, 14),
              borderColor: ls.color,
              borderSize: ls.size,
            },
          },
        ];
      }
      return [];
    },
  });

  // 3. Ellipse
  registerOverlay({
    name: 'ellipseShape',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ chart, coordinates, overlay }) => {
      if (coordinates.length === 2) {
        const ls = readCustomOverlayLineStyle(overlay, chart, 1.5);
        const cx = (coordinates[0].x + coordinates[1].x) / 2;
        const cy = (coordinates[0].y + coordinates[1].y) / 2;
        const rx = Math.max(Math.abs(coordinates[1].x - coordinates[0].x) / 2, 2);
        const ry = Math.max(Math.abs(coordinates[1].y - coordinates[0].y) / 2, 2);
        return [
          {
            type: 'polygon',
            attrs: { coordinates: buildEllipsePoints(cx, cy, rx, ry) },
            styles: {
              style: 'stroke_fill',
              color: hexWithOpacity(ls.color, 14),
              borderColor: ls.color,
              borderSize: ls.size,
            },
          },
        ];
      }
      return [];
    },
  });

  // 4. Triangle
  registerOverlay({
    name: 'triangleShape',
    totalStep: 4,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ chart, coordinates, overlay }) => {
      const ls = readCustomOverlayLineStyle(overlay, chart, 1.5);
      if (coordinates.length === 2) {
        return [
          {
            type: 'line',
            attrs: { coordinates },
            styles: { color: ls.color, size: ls.size, style: ls.style, dashedValue: ls.dashedValue },
          },
        ];
      }
      if (coordinates.length === 3) {
        return [
          {
            type: 'polygon',
            attrs: { coordinates },
            styles: {
              style: 'stroke_fill',
              color: hexWithOpacity(ls.color, 16),
              borderColor: ls.color,
              borderSize: ls.size,
            },
          },
        ];
      }
      return [];
    },
  });

  // 5. Arrow Line
  registerOverlay({
    name: 'arrowLine',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ chart, coordinates, overlay }) => {
      if (coordinates.length === 2) {
        const ls = readCustomOverlayLineStyle(overlay, chart, 2);
        const [p1, p2] = coordinates;
        const angle = Math.atan2(p2.y - p1.y, p2.x - p1.x);
        const headLen = 13;
        const left = {
          x: p2.x - headLen * Math.cos(angle - Math.PI / 6),
          y: p2.y - headLen * Math.sin(angle - Math.PI / 6),
        };
        const right = {
          x: p2.x - headLen * Math.cos(angle + Math.PI / 6),
          y: p2.y - headLen * Math.sin(angle + Math.PI / 6),
        };
        return [
          {
            type: 'line',
            attrs: { coordinates: [p1, p2] },
            styles: { color: ls.color, size: ls.size, style: ls.style, dashedValue: ls.dashedValue },
          },
          {
            type: 'polygon',
            attrs: { coordinates: [p2, left, right] },
            styles: { style: 'fill', color: ls.color },
          },
        ];
      }
      return [];
    },
  });

  // 6. TradingView-Style Price & Bar Measure Ruler (Transient, 3-line stats, perpendicular arrows, blue X/Y range)
  const resolveMeasureBarIndex = (
    dataList: ReadonlyArray<{ timestamp: number }>,
    pt: { timestamp?: number; dataIndex?: number } | undefined
  ): number => {
    const len = dataList.length;
    if (len === 0 || !pt) return 0;
    if (typeof pt.dataIndex === 'number' && Number.isFinite(pt.dataIndex)) {
      const idx = Math.round(pt.dataIndex);
      if (idx >= 0 && idx < len && (typeof pt.timestamp !== 'number' || dataList[idx]?.timestamp === pt.timestamp)) {
        return idx;
      }
    }
    if (typeof pt.timestamp === 'number' && Number.isFinite(pt.timestamp)) {
      let lo = 0;
      let hi = len - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const ts = dataList[mid].timestamp;
        if (ts === pt.timestamp) return mid;
        if (ts < pt.timestamp) lo = mid + 1;
        else hi = mid - 1;
      }
      if (lo >= len) return len - 1;
      if (lo === 0) return 0;
      return Math.abs(dataList[lo].timestamp - pt.timestamp) < Math.abs(dataList[lo - 1].timestamp - pt.timestamp)
        ? lo
        : lo - 1;
    }
    return 0;
  };

  const buildMeasureContext = (
    chart: {
      getSymbol: () => { ticker?: string; pricePrecision?: number } | null;
      getDataList: () => ReadonlyArray<{ timestamp: number; volume?: number }>;
    },
    overlay: Overlay<unknown>,
    yAxis: { isInCandle?: () => boolean } | null | undefined
  ) => {
    const [p1, p2] = overlay.points;
    const dataList = chart.getDataList() ?? [];
    const idx1 = resolveMeasureBarIndex(dataList, p1);
    const idx2 = resolveMeasureBarIndex(dataList, p2);
    const { symbol, precision, isCandlePane } = resolveOverlaySymbolAndCandleFlag(
      chart,
      overlay,
      yAxis
    );
    return computeMeasureStats({
      startVal: p1.value ?? 0,
      endVal: p2.value ?? 0,
      startIndex: idx1,
      endIndex: idx2,
      startTimestamp: p1.timestamp,
      endTimestamp: p2.timestamp,
      dataList,
      symbol,
      precision,
      isCandlePane,
    });
  };

  registerOverlay({
    name: 'measureRuler',
    totalStep: 3,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ chart, coordinates, overlay, bounding, yAxis }) => {
      if (coordinates.length < 2 || overlay.points.length < 2) return [];
      const [c1, c2] = coordinates;
      const stats = buildMeasureContext(chart, overlay, yAxis);

      const x = Math.min(c1.x, c2.x);
      const y = Math.min(c1.y, c2.y);
      const width = Math.abs(c2.x - c1.x);
      const height = Math.abs(c2.y - c1.y);
      const midX = (c1.x + c2.x) / 2;
      const midY = (c1.y + c2.y) / 2;

      const figures: Array<{
        type: string;
        attrs: unknown;
        styles?: unknown;
        ignoreEvent?: boolean;
      }> = [
        {
          type: 'rect',
          ignoreEvent: true,
          attrs: { x, y, width, height },
          styles: { style: 'fill', color: stats.fillColor },
        },
      ];

      // Vertical directional arrow (center X, from start Y to end Y)
      const dy = c2.y - c1.y;
      if (Math.abs(dy) >= 2) {
        const dirY = dy > 0 ? 1 : -1;
        const head = Math.min(7, Math.abs(dy) * 0.45);
        figures.push(
          {
            type: 'line',
            ignoreEvent: true,
            attrs: { coordinates: [{ x: midX, y: c1.y }, { x: midX, y: c2.y }] },
            styles: { color: stats.accentColor, size: 1 },
          },
          {
            type: 'line',
            ignoreEvent: true,
            attrs: {
              coordinates: [
                { x: midX - head * 0.7, y: c2.y - dirY * head },
                { x: midX, y: c2.y },
                { x: midX + head * 0.7, y: c2.y - dirY * head },
              ],
            },
            styles: { color: stats.accentColor, size: 1 },
          }
        );
      }

      // Horizontal directional arrow (center Y, from start X to end X)
      const dx = c2.x - c1.x;
      if (stats.barDiffAbs > 0 && Math.abs(dx) >= 2) {
        const dirX = dx > 0 ? 1 : -1;
        const head = Math.min(7, Math.abs(dx) * 0.45);
        figures.push(
          {
            type: 'line',
            ignoreEvent: true,
            attrs: { coordinates: [{ x: c1.x, y: midY }, { x: c2.x, y: midY }] },
            styles: { color: stats.accentColor, size: 1 },
          },
          {
            type: 'line',
            ignoreEvent: true,
            attrs: {
              coordinates: [
                { x: c2.x - dirX * head, y: midY - head * 0.7 },
                { x: c2.x, y: midY },
                { x: c2.x - dirX * head, y: midY + head * 0.7 },
              ],
            },
            styles: { color: stats.accentColor, size: 1 },
          }
        );
      }

      figures.push({
        type: 'measureLabelBox',
        ignoreEvent: true,
        attrs: {
          centerX: midX,
          anchorTopY: y,
          anchorBottomY: y + height,
          boundingWidth: bounding.width,
          boundingHeight: bounding.height,
          placeAbove: stats.isUp,
          backgroundColor: stats.accentColor,
          lines: [stats.line1, stats.line2, stats.line3],
        },
      });

      return figures;
    },
    createYAxisFigures: ({ chart, coordinates, overlay, bounding, yAxis }) => {
      if (coordinates.length < 2 || overlay.points.length < 2) return [];
      const [c1, c2] = coordinates;
      const [p1, p2] = overlay.points;
      const { symbol, precision, isCandlePane } = resolveOverlaySymbolAndCandleFlag(
        chart,
        overlay,
        yAxis
      );
      const startPriceLabel = formatOverlayPriceForSymbol(symbol, p1.value ?? 0, precision, isCandlePane);
      const endPriceLabel = formatOverlayPriceForSymbol(symbol, p2.value ?? 0, precision, isCandlePane);
      const isFromZero = yAxis?.isFromZero?.() ?? true;
      const topY = Math.min(c1.y, c2.y);
      const bandH = Math.abs(c2.y - c1.y);

      const figures: Array<{
        type: string;
        attrs: unknown;
        styles?: unknown;
        ignoreEvent?: boolean;
      }> = [];
      if (bandH > 0) {
        figures.push({
          type: 'rect',
          ignoreEvent: true,
          attrs: { x: 0, y: topY, width: bounding.width, height: bandH },
          styles: { style: 'fill', color: 'rgba(41, 98, 255, 0.16)' },
        });
      }

      const endpoints = [
        { y: c1.y, text: startPriceLabel, priority: 0 },
        { y: c2.y, text: endPriceLabel, priority: 1 },
      ].filter((pt) => Number.isFinite(pt.y) && pt.y >= -2 && pt.y <= bounding.height + 2 && pt.text);

      if (endpoints.length > 0) {
        const adjusted = resolveNonOverlappingYPositions(
          endpoints.map((e) => ({ y: e.y, priority: e.priority })),
          bounding.height,
          18
        );
        endpoints.forEach((pt, idx) => {
          const pill = buildTradingViewYAxisPill({
            boundingWidth: bounding.width,
            boundingHeight: bounding.height,
            isFromZero,
            y: adjusted[idx],
            text: pt.text,
            color: '#2962ff',
          });
          if (pill) figures.push(pill);
        });
      }
      return figures;
    },
    createXAxisFigures: ({ chart, coordinates, overlay, bounding }) => {
      if (coordinates.length < 2 || overlay.points.length < 2) return [];
      const [c1, c2] = coordinates;
      const [p1, p2] = overlay.points;
      const dataList = chart.getDataList() ?? [];
      const idx1 = resolveMeasureBarIndex(dataList, p1);
      const idx2 = resolveMeasureBarIndex(dataList, p2);
      const ts1 = p1.timestamp ?? dataList[idx1]?.timestamp;
      const ts2 = p2.timestamp ?? dataList[idx2]?.timestamp;
      const avgBarStep =
        dataList.length > 1
          ? Math.abs(dataList[dataList.length - 1].timestamp - dataList[0].timestamp) / (dataList.length - 1)
          : 86_400_000;
      const includeTime = avgBarStep < 86_400_000;
      const startDateLabel = formatMeasureAxisDate(ts1, includeTime);
      const endDateLabel = formatMeasureAxisDate(ts2, includeTime);
      const leftX = Math.min(c1.x, c2.x);
      const bandW = Math.abs(c2.x - c1.x);

      const figures: Array<{
        type: string;
        attrs: unknown;
        styles?: unknown;
        ignoreEvent?: boolean;
      }> = [];
      if (bandW > 0) {
        figures.push({
          type: 'rect',
          ignoreEvent: true,
          attrs: { x: leftX, y: 0, width: bandW, height: bounding.height },
          styles: { style: 'fill', color: 'rgba(41, 98, 255, 0.16)' },
        });
      }

      const addDatePill = (rawX: number, label: string) => {
        if (!label || !Number.isFinite(rawX) || rawX < 0 || rawX > bounding.width) return;
        const clampedX = Math.max(40, Math.min(Math.max(40, bounding.width - 40), rawX));
        figures.push({
          type: 'text',
          ignoreEvent: true,
          attrs: { x: clampedX, y: 2, text: label, align: 'center', baseline: 'top' },
          styles: {
            style: 'fill',
            color: '#ffffff',
            backgroundColor: '#2962ff',
            paddingLeft: 6,
            paddingRight: 6,
            paddingTop: 3,
            paddingBottom: 3,
            borderRadius: 2,
            size: 11,
            weight: '500',
            family: '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif',
          },
        });
      };

      addDatePill(c1.x, startDateLabel);
      if (Math.abs(c2.x - c1.x) >= 68) {
        addDatePill(c2.x, endDateLabel);
      }
      return figures;
    },
  });

  // 7. Trend-Based Fibonacci Extension (3 Points)
  registerOverlay({
    name: 'fibExtension',
    totalStep: 4,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ chart, coordinates, overlay, bounding, yAxis }) => {
      const figures: Array<{
        type: string;
        attrs: unknown;
        styles?: unknown;
        ignoreEvent?: boolean;
      }> = [];

      if (coordinates.length >= 2) {
        figures.push({
          type: 'line',
          attrs: { coordinates: coordinates.slice(0, 3) },
          styles: { style: 'dashed', color: '#787b86', size: 1 },
        });
      }

      if (coordinates.length === 3 && overlay.points.length >= 3) {
        const [p0, p1, p2] = overlay.points;
        const [c0, c1, c2] = coordinates;
        const { symbol, precision, isCandlePane } = resolveOverlaySymbolAndCandleFlag(
          chart,
          overlay,
          yAxis
        );
        const valDiff = (p1.value ?? 0) - (p0.value ?? 0);
        const yDiff = c1.y - c0.y;
        const levels = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.272, 1.618, 2.618];
        const colors = [
          '#787b86',
          '#ef5350',
          '#f59e0b',
          '#22c55e',
          '#26a69a',
          '#2962ff',
          '#94a3b8',
          '#ab47bc',
          '#ec4899',
          '#06b6d4',
        ];

        levels.forEach((lvl, idx) => {
          const y = c2.y + yDiff * lvl;
          const price = (p2.value ?? 0) + valDiff * lvl;
          const color = colors[idx % colors.length];
          const formatted = formatOverlayPriceForSymbol(symbol, price, precision, isCandlePane);
          figures.push(
            {
              type: 'line',
              attrs: {
                coordinates: [
                  { x: Math.min(c2.x, bounding.width), y },
                  { x: bounding.width, y },
                ],
              },
              styles: { color, size: 1 },
            },
            {
              type: 'text',
              ignoreEvent: true,
              attrs: {
                x: c2.x + 6,
                y: y - 4,
                text: `${lvl} (${formatted})`,
                align: 'left',
                baseline: 'bottom',
              },
              styles: {
                color,
                size: 11,
                backgroundColor: 'transparent',
                family: '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif',
              },
            }
          );
        });
      }
      return figures;
    },
  });

  // 8. ABCD Pattern (4 Points)
  registerOverlay({
    name: 'abcdPattern',
    totalStep: 5,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ chart, coordinates, overlay }) => {
      const ls = readCustomOverlayLineStyle(overlay, chart, 2);
      const labels = ['A', 'B', 'C', 'D'];
      const figures: Array<{
        type: string;
        attrs: unknown;
        styles?: unknown;
        ignoreEvent?: boolean;
      }> = [];

      if (coordinates.length >= 2) {
        figures.push({
          type: 'line',
          attrs: { coordinates },
          styles: { color: ls.color, size: ls.size, style: ls.style, dashedValue: ls.dashedValue },
        });
      }
      if (coordinates.length >= 3) {
        figures.push({
          type: 'line',
          attrs: { coordinates: [coordinates[0], coordinates[2]] },
          styles: { style: 'dashed', color: '#787b86', size: 1 },
        });
      }
      if (coordinates.length === 4) {
        figures.push({
          type: 'line',
          attrs: { coordinates: [coordinates[1], coordinates[3]] },
          styles: { style: 'dashed', color: '#787b86', size: 1 },
        });
      }
      coordinates.forEach((c, idx) => {
        figures.push({
          type: 'text',
          ignoreEvent: true,
          attrs: { x: c.x, y: c.y - 12, text: labels[idx] ?? '', align: 'center', baseline: 'bottom' },
          styles: {
            color: '#ffffff',
            backgroundColor: '#1e222d',
            borderColor: ls.color,
            borderSize: 1,
            paddingLeft: 5,
            paddingRight: 5,
            paddingTop: 2,
            paddingBottom: 2,
            borderRadius: 3,
            size: 11,
          },
        });
      });
      return figures;
    },
  });

  // 9. XABCD Harmonic Pattern (5 Points)
  registerOverlay({
    name: 'xabcdPattern',
    totalStep: 6,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ chart, coordinates, overlay }) => {
      const ls = readCustomOverlayLineStyle(overlay, chart, 2);
      const labels = ['X', 'A', 'B', 'C', 'D'];
      const figures: Array<{
        type: string;
        attrs: unknown;
        styles?: unknown;
        ignoreEvent?: boolean;
      }> = [];

      if (coordinates.length >= 3) {
        figures.push({
          type: 'polygon',
          attrs: { coordinates: [coordinates[0], coordinates[1], coordinates[2]] },
          styles: {
            style: 'fill',
            color: hexWithOpacity(ls.color, 14),
          },
        });
      }
      if (coordinates.length >= 5) {
        figures.push({
          type: 'polygon',
          attrs: { coordinates: [coordinates[2], coordinates[3], coordinates[4]] },
          styles: {
            style: 'fill',
            color: 'rgba(38, 166, 154, 0.16)',
          },
        });
      }
      if (coordinates.length >= 2) {
        figures.push({
          type: 'line',
          attrs: { coordinates },
          styles: { color: ls.color, size: ls.size, style: ls.style, dashedValue: ls.dashedValue },
        });
      }
      if (coordinates.length >= 4) {
        figures.push({
          type: 'line',
          attrs: { coordinates: [coordinates[1], coordinates[3]] },
          styles: { style: 'dashed', color: '#787b86', size: 1 },
        });
      }
      if (coordinates.length >= 5) {
        figures.push({
          type: 'line',
          attrs: { coordinates: [coordinates[0], coordinates[4]] },
          styles: { style: 'dashed', color: '#787b86', size: 1 },
        });
      }
      coordinates.forEach((c, idx) => {
        figures.push({
          type: 'text',
          ignoreEvent: true,
          attrs: { x: c.x, y: c.y - 12, text: labels[idx] ?? '', align: 'center', baseline: 'bottom' },
          styles: {
            color: '#ffffff',
            backgroundColor: '#1e293b',
            paddingLeft: 5,
            paddingRight: 5,
            paddingTop: 2,
            paddingBottom: 2,
            borderRadius: 3,
            size: 11,
          },
        });
      });
      return figures;
    },
  });

  // 10 & 11. Long & Short Risk/Reward Position Tools (3 Points: Entry -> Target -> Stop)
  const registerPositionTool = (name: string, isLong: boolean) => {
    registerOverlay({
      name,
      totalStep: 4,
      needDefaultPointFigure: true,
      needDefaultXAxisFigure: true,
      needDefaultYAxisFigure: false,
      createPointFigures: ({ chart, coordinates, overlay }) => {
        if (coordinates.length < 2) return [];
        const theme = detectChartThemeFromStyles(chart?.getStyles?.());
        const cEntry = coordinates[0];
        const cTarget = coordinates[1];
        const cStop = coordinates[2] ?? {
          x: cTarget.x,
          y: cEntry.y + (cEntry.y - cTarget.y) * 0.5,
        };

        const xLeft = Math.min(cEntry.x, cTarget.x);
        const width = Math.max(Math.abs(cTarget.x - cEntry.x), 96);

        const entryVal = overlay.points[0]?.value ?? 0;
        const targetVal = overlay.points[1]?.value ?? entryVal;
        const stopVal = overlay.points[2]?.value ?? entryVal;

        const reward = Math.abs(targetVal - entryVal);
        const risk = Math.abs(entryVal - stopVal);
        const rr = risk > 0 ? (reward / risk).toFixed(2) : '—';
        const profitPct = entryVal ? ((reward / entryVal) * 100).toFixed(2) : '0.00';
        const lossPct = entryVal ? ((risk / entryVal) * 100).toFixed(2) : '0.00';

        const profitY = Math.min(cEntry.y, cTarget.y);
        const profitH = Math.abs(cTarget.y - cEntry.y);
        const lossY = Math.min(cEntry.y, cStop.y);
        const lossH = Math.abs(cStop.y - cEntry.y);

        return [
          {
            type: 'rect',
            attrs: { x: xLeft, y: profitY, width, height: profitH },
            styles: {
              style: 'stroke_fill',
              color: 'rgba(38, 166, 154, 0.22)',
              borderColor: '#26a69a',
              borderSize: 1,
            },
          },
          {
            type: 'rect',
            attrs: { x: xLeft, y: lossY, width, height: lossH },
            styles: {
              style: 'stroke_fill',
              color: 'rgba(239, 83, 80, 0.22)',
              borderColor: '#ef5350',
              borderSize: 1,
            },
          },
          {
            type: 'line',
            attrs: {
              coordinates: [
                { x: xLeft, y: cEntry.y },
                { x: xLeft + width, y: cEntry.y },
              ],
            },
            styles: { color: theme === 'light' ? '#64748b' : '#cbd5e1', size: 1.5 },
          },
          {
            type: 'text',
            ignoreEvent: true,
            attrs: {
              x: xLeft + width / 2,
              y: cEntry.y,
              text: `${isLong ? 'LONG' : 'SHORT'} · R:R ${rr} · TP +${profitPct}% / SL -${lossPct}%`,
              align: 'center',
              baseline: 'middle',
            },
            styles: {
              color: '#ffffff',
              backgroundColor: '#1e222d',
              paddingLeft: 8,
              paddingRight: 8,
              paddingTop: 4,
              paddingBottom: 4,
              borderRadius: 3,
              size: 11,
              family: '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif',
            },
          },
        ];
      },
      createYAxisFigures: ({ chart, coordinates, overlay, bounding, yAxis }) => {
        if (coordinates.length < 2) return [];
        const { symbol, precision, isCandlePane } = resolveOverlaySymbolAndCandleFlag(
          chart,
          overlay,
          yAxis
        );
        const isFromZero = yAxis?.isFromZero?.() ?? true;

        const candidates: Array<{ y: number; text: string; color: string; priority: number }> = [];
        const entryRes = resolveSnappedY(
          yAxis,
          coordinates[0].y,
          symbol,
          overlay.points[0]?.value,
          isCandlePane
        );
        const targetRes = resolveSnappedY(
          yAxis,
          coordinates[1].y,
          symbol,
          overlay.points[1]?.value,
          isCandlePane
        );

        const pushIfVisible = (res: { value: number; y: number }, color: string, priority: number) => {
          if (!Number.isFinite(res.y) || res.y < -2 || res.y > bounding.height + 2) return;
          const text = formatOverlayPriceForSymbol(symbol, res.value, precision, isCandlePane);
          if (text) {
            candidates.push({ y: res.y, text, color, priority });
          }
        };

        pushIfVisible(targetRes, '#089981', 1);
        pushIfVisible(entryRes, '#64748b', 0);
        if (coordinates.length >= 3 && overlay.points[2]) {
          const stopRes = resolveSnappedY(
            yAxis,
            coordinates[2].y,
            symbol,
            overlay.points[2]?.value,
            isCandlePane
          );
          pushIfVisible(stopRes, '#f23645', 2);
        }

        if (candidates.length === 0) return [];
        const adjustedYs = resolveNonOverlappingYPositions(
          candidates.map((c) => ({ y: c.y, priority: c.priority })),
          bounding.height,
          18
        );

        return candidates
          .map((item, idx) =>
            buildTradingViewYAxisPill({
              boundingWidth: bounding.width,
              boundingHeight: bounding.height,
              isFromZero,
              y: adjustedYs[idx],
              text: item.text,
              color: item.color,
            })
          )
          .filter((fig): fig is NonNullable<typeof fig> => fig !== null);
      },
    });
  };

  registerPositionTool('longPosition', true);
  registerPositionTool('shortPosition', false);

  // 12. TradingView Text Callout (Interactive, clickable, draggable, editable note)
  registerOverlay({
    name: 'simpleAnnotation',
    totalStep: 2,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ chart, overlay, coordinates, bounding }) => {
      if (coordinates.length < 1) return [];
      const c = coordinates[0];
      const ls = readCustomOverlayLineStyle(overlay, chart, 1.5);
      const rawText =
        typeof overlay.extendData === 'string'
          ? overlay.extendData
          : typeof overlay.extendData === 'function'
            ? String((overlay.extendData as (ov: Overlay<unknown>) => string)(overlay) ?? '')
            : '';
      const displayText = rawText.trim().length > 0 ? rawText : 'Text';

      // Flip callout downward if anchor is near top edge so the note stays inside the pane
      const dirUp = c.y >= 78;
      const stemEndY = dirUp ? c.y - 42 : c.y + 42;
      const boxX = Math.max(48, Math.min(Math.max(48, bounding.width - 48), c.x));
      const dotRadius = Math.max(3, ls.size + 1.5);

      return [
        {
          type: 'line',
          attrs: {
            coordinates: [
              { x: c.x, y: c.y },
              { x: boxX, y: stemEndY },
            ],
          },
          styles: {
            color: ls.color,
            size: ls.size,
            style: ls.style,
            dashedValue: ls.dashedValue,
          },
        },
        {
          type: 'circle',
          attrs: {
            x: c.x,
            y: c.y,
            r: dotRadius,
          },
          styles: {
            style: 'fill',
            color: ls.color,
          },
        },
        {
          type: 'text',
          attrs: {
            x: boxX,
            y: stemEndY,
            text: displayText,
            align: 'center',
            baseline: dirUp ? 'bottom' : 'top',
          },
          styles: {
            style: 'stroke_fill',
            color: '#f8fafc',
            backgroundColor: '#131722',
            borderColor: ls.color,
            borderSize: Math.max(1.5, ls.size),
            paddingLeft: 10,
            paddingRight: 10,
            paddingTop: 6,
            paddingBottom: 6,
            borderRadius: 6,
            size: 12,
            weight: '500',
            family: '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif',
          },
        },
      ];
    },
  });

  // 13. TradingView Plain Text (Interactive, clickable, draggable, editable chart text)
  registerOverlay({
    name: 'plainText',
    totalStep: 2,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ chart, overlay, coordinates }) => {
      if (coordinates.length < 1) return [];
      const c = coordinates[0];
      const ls = readCustomOverlayLineStyle(overlay, chart, 1.5);
      const rawText = typeof overlay.extendData === 'string' ? overlay.extendData : '';
      const displayText = rawText.trim().length > 0 ? rawText : 'Text';
      const fontSize = Math.round(12 + Math.max(0, ls.size - 1) * 2.5);

      return [
        {
          type: 'text',
          attrs: {
            x: c.x,
            y: c.y,
            text: displayText,
            align: 'center',
            baseline: 'middle',
          },
          styles: {
            style: 'fill',
            color: ls.color,
            backgroundColor: 'rgba(14, 17, 23, 0.45)',
            paddingLeft: 6,
            paddingRight: 6,
            paddingTop: 4,
            paddingBottom: 4,
            borderRadius: 4,
            size: fontSize,
            weight: '600',
            family: '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif',
          },
        },
      ];
    },
  });

  // 14. TradingView Flag Mark (Vertical pole + notched pennant flag, color/thickness customizable)
  registerOverlay({
    name: 'flagMark',
    totalStep: 2,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ chart, overlay, coordinates }) => {
      if (coordinates.length < 1) return [];
      const c = coordinates[0];
      const ls = readCustomOverlayLineStyle(overlay, chart, 1.5);
      const dirUp = c.y >= 54;
      const poleTopY = dirUp ? c.y - 36 : c.y + 36;
      const flagTopY = dirUp ? poleTopY : poleTopY - 15;
      const flagBottomY = flagTopY + 15;
      const flagMidY = flagTopY + 7.5;
      const flagRightX = c.x + 24;
      const notchX = c.x + 18;

      return [
        {
          type: 'line',
          attrs: {
            coordinates: [
              { x: c.x, y: c.y },
              { x: c.x, y: poleTopY },
            ],
          },
          styles: {
            color: ls.color,
            size: Math.max(1.5, ls.size),
            style: ls.style,
            dashedValue: ls.dashedValue,
          },
        },
        {
          type: 'circle',
          attrs: {
            x: c.x,
            y: c.y,
            r: Math.max(3, ls.size + 1.2),
          },
          styles: {
            style: 'fill',
            color: ls.color,
          },
        },
        {
          type: 'polygon',
          attrs: {
            coordinates: [
              { x: c.x, y: flagTopY },
              { x: flagRightX, y: flagTopY },
              { x: notchX, y: flagMidY },
              { x: flagRightX, y: flagBottomY },
              { x: c.x, y: flagBottomY },
            ],
          },
          styles: {
            style: 'stroke_fill',
            color: hexWithOpacity(ls.color, 85),
            borderColor: ls.color,
            borderSize: Math.max(1.2, ls.size),
          },
        },
      ];
    },
  });

  // 15. Interactive Resizable Chart Image Annotation (Local uploaded images only; drag body to move, drag corners to resize)
  registerOverlay({
    name: 'chartImage',
    totalStep: 2,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: false,
    performEventPressedMove: ({ points, performPointIndex, performPoint }) => {
      if (points[performPointIndex]) {
        points[performPointIndex] = {
          ...(typeof performPoint.timestamp === 'number'
            ? { timestamp: performPoint.timestamp }
            : {}),
          ...(typeof performPoint.dataIndex === 'number'
            ? { dataIndex: performPoint.dataIndex }
            : {}),
          ...(typeof performPoint.value === 'number' ? { value: performPoint.value } : {}),
        };
      }
    },
    createPointFigures: ({ chart, overlay, coordinates }) => {
      if (coordinates.length < 1) return [];
      const ls = readCustomOverlayLineStyle(overlay, chart, 1.5);
      const data = readChartImageExtendData(overlay.extendData);

      let x = 0;
      let y = 0;
      let width = data.width ?? 200;
      let height = data.height ?? 130;

      if (coordinates.length >= 2) {
        const c0 = coordinates[0];
        const c1 = coordinates[1];
        x = Math.round(Math.min(c0.x, c1.x));
        y = Math.round(Math.min(c0.y, c1.y));
        width = Math.max(40, Math.round(Math.abs(c1.x - c0.x)));
        height = Math.max(40, Math.round(Math.abs(c1.y - c0.y)));
      } else {
        const c = coordinates[0];
        x = Math.round(c.x - width / 2);
        y = Math.round(c.y - height / 2);
      }

      if (data.src && data.src.startsWith('data:image/') && !annotationImageCache.has(data.src) && typeof Image !== 'undefined') {
        const img = new Image();
        const entry: CachedAnnotationImage = { img, status: 'loading' };
        annotationImageCache.set(data.src, entry);
        img.onload = () => {
          entry.status = 'loaded';
          try {
            chart.overrideOverlay({ id: overlay.id });
          } catch {
            // Ignore if chart or overlay was already disposed
          }
        };
        img.onerror = () => {
          entry.status = 'error';
          try {
            chart.overrideOverlay({ id: overlay.id });
          } catch {
            // Ignore if chart or overlay was already disposed
          }
        };
        img.src = data.src;
      }

      return [
        {
          type: 'chartImageBox',
          attrs: {
            x,
            y,
            width,
            height,
            src: data.src.startsWith('data:image/') ? data.src : '',
            borderColor: ls.color,
            borderSize: ls.size,
          },
        },
      ];
    },
  });

  // 16. Enhanced Freehand Brush (smooth quadratic curve, 11px hit-test, and right-margin drag support)
  registerOverlay({
    name: 'brush',
    totalStep: 2,
    drawingMode: 'continuous',
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ chart, overlay, coordinates }) => {
      if (coordinates.length < 2) return [];
      const ls = readCustomOverlayLineStyle(overlay, chart, 2);
      return [
        {
          type: 'freehandStroke',
          attrs: {
            coordinates,
            color: ls.color,
            size: ls.size,
            style: ls.style,
            dashedValue: ls.dashedValue,
          },
        },
      ];
    },
  });
}
