import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  memo,
} from "react";
import { RotateCcw } from "lucide-react";
import type { Sample } from "./types";
import { loadUnits, type LoadUnit } from "./calibration";
export const metrics = {
  throttle: { label: "Throttle", unit: "%", color: "#ffbb00" },
  voltage: { label: "Voltage", unit: "V", color: "#ff5757" },
  current: { label: "Current", unit: "A", color: "#3b82f6" },
  power: { label: "Power", unit: "W", color: "#a855f7" },
  thrustG: { label: "Thrust", unit: "g", color: "#35c581" },
  efficiency: { label: "Efficiency", unit: "g/W", color: "#14b8a6" },
  rpm: { label: "RPM", unit: "kRPM", color: "#84cc16" },
  escTemp: { label: "ESC temp", unit: "°C", color: "#f97316" },
} as const;
export type Metric = keyof typeof metrics;
export const metricOrder = Object.keys(metrics) as Metric[];
export const isMotorMetric = (key: Metric) =>
  key === "escTemp" || key === "rpm";
export const MAX_CURVE_RADIUS = 10;
export type TimeRange = [number, number];
const MIN_ZOOM_SPAN_SECONDS = 0.2;
const ZOOM_WHEEL_SENSITIVITY = 0.0015;
export function chartPattern(index: number) {
  const kind = ((index % 3) + 3) % 3;
  if (kind === 1) return { label: "dashed", dash: "7 4" } as const;
  if (kind === 2) return { label: "dotted", dash: "2 3" } as const;
  return { label: "solid", dash: undefined } as const;
}
export function MetricSelector({
  selected,
  onChange,
  unit,
  ariaPrefix = "Show",
  showMotorTelemetry = false,
  smooth = 0,
  onSmoothChange,
  zoomed = false,
  onResetZoom,
}: {
  selected: Metric[];
  onChange: (m: Metric[]) => void;
  unit: LoadUnit;
  ariaPrefix?: string;
  showMotorTelemetry?: boolean;
  smooth?: number;
  onSmoothChange?: (value: number) => void;
  zoomed?: boolean;
  onResetZoom?: () => void;
}) {
  return (
    <div className="metric-selector">
      {metricOrder
        .filter((key) => showMotorTelemetry || !isMotorMetric(key))
        .map((key) => (
          <label key={key} style={{ color: metrics[key].color }}>
            <input
              type="checkbox"
              aria-label={`${ariaPrefix} ${metrics[key].label}`}
              checked={selected.includes(key)}
              onChange={(e) =>
                onChange(
                  metricOrder.filter((k) =>
                    e.target.checked
                      ? selected.includes(k) || k === key
                      : selected.includes(k) && k !== key,
                  ),
                )
              }
            />
            {metrics[key].label} ({key === "thrustG" ? unit : metrics[key].unit}
            )
          </label>
        ))}
      {onSmoothChange && (
        <label
          className="chart-smoothing"
          title="0: straight lines. ±1: curves through raw data. ±2–10: centered smoothing on each side. Readouts follow the displayed curve."
        >
          Smooth
          <input
            type="range"
            min={0}
            max={MAX_CURVE_RADIUS}
            step={1}
            aria-label="Smooth sensor traces"
            aria-valuetext={
              smooth
                ? `${smooth} ${smooth === 1 ? "sample" : "samples"} each side`
                : "Off"
            }
            value={smooth}
            onChange={(e) => onSmoothChange(e.target.valueAsNumber)}
          />
          <span>
            {smooth
              ? `±${smooth} ${smooth === 1 ? "sample" : "samples"}`
              : "0 · Off"}
          </span>
        </label>
      )}
      {zoomed && onResetZoom && (
        <button
          type="button"
          className="chart-reset-view"
          onClick={onResetZoom}
          title="Reset horizontal zoom"
        >
          <RotateCcw size={13} aria-hidden="true" />
          Reset view
        </button>
      )}
    </div>
  );
}
export type ChartSeries = {
  id: string;
  name: string;
  notes?: string;
  samples: Sample[];
  motors?: number[];
  _curves?: PlottedCurve[];
};
const seriesLabel = (series: ChartSeries) =>
  series.notes?.trim() || series.name;
export const metricUnit = (key: Metric, unit: LoadUnit) =>
  key === "thrustG" ? unit : metrics[key].unit;
const EFFICIENCY_GATE_START_W = 0.5;
const EFFICIENCY_GATE_FULL_W = 2;
function smoothstep(start: number, end: number, value: number) {
  const t = Math.max(0, Math.min(1, (value - start) / (end - start)));
  return t * t * (3 - 2 * t);
}
export function clampTimeRange(
  range: TimeRange,
  full: TimeRange,
): TimeRange | undefined {
  const fullSpan = full[1] - full[0];
  if (!(fullSpan > 0)) return undefined;
  const start = Math.max(full[0], Math.min(range[0], full[1]));
  const end = Math.max(start, Math.min(range[1], full[1]));
  if (!(end > start) || end - start >= fullSpan - 1e-9) return undefined;
  return [start, end];
}
export function zoomTimeRange(
  current: TimeRange,
  full: TimeRange,
  anchor: number,
  factor: number,
): TimeRange | undefined {
  const fullSpan = full[1] - full[0];
  if (!(fullSpan > 0) || !(factor > 0) || !Number.isFinite(factor))
    return undefined;
  const domain = clampTimeRange(current, full) ?? full;
  const span = domain[1] - domain[0];
  const minSpan = Math.min(
    fullSpan,
    Math.max(MIN_ZOOM_SPAN_SECONDS, fullSpan / 200),
  );
  const nextSpan = Math.max(minSpan, Math.min(fullSpan, span * factor));
  if (nextSpan >= fullSpan - 1e-9) return undefined;
  const ratio = Math.max(0, Math.min(1, anchor));
  const anchorTime = domain[0] + span * ratio;
  let start = anchorTime - nextSpan * ratio;
  let end = start + nextSpan;
  if (start < full[0]) {
    end += full[0] - start;
    start = full[0];
  }
  if (end > full[1]) {
    start -= end - full[1];
    end = full[1];
  }
  if (start < full[0]) start = full[0];
  return [start, end];
}
function chartTimeRange(
  series: ChartSeries[],
  active: Metric[],
): TimeRange | undefined {
  let minimum = Infinity;
  let maximum = -Infinity;
  for (const item of series)
    for (const sample of item.samples)
      for (const key of active) {
        const seconds = metricTimeMs(sample, key) / 1000;
        if (!Number.isFinite(seconds)) continue;
        minimum = Math.min(minimum, seconds);
        maximum = Math.max(maximum, seconds);
      }
  return minimum < maximum ? [minimum, maximum] : undefined;
}
function upperBound(values: number[], target: number) {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (values[middle] <= target) low = middle + 1;
    else high = middle;
  }
  return low;
}
// Start a new average when leaving a hold or reversing direction.
function throttleEdges(samples: Sample[]) {
  const edges: number[] = [];
  let previousDirection = 0;
  for (let i = 1; i < samples.length; i++) {
    const direction = Math.sign(samples[i].throttle - samples[i - 1].throttle);
    if (direction && direction !== previousDirection)
      edges.push(metricTimeMs(samples[i], "throttle"));
    previousDirection = direction;
  }
  return edges;
}

export function chartEfficiency(
  sample: { thrustG?: number; power?: number } | undefined,
) {
  if (!sample || sample.thrustG === undefined || sample.power === undefined)
    return undefined;
  if (!(sample.power > 0)) return 0;
  // Fade low-power samples in instead of stepping at a hard cutoff. The
  // current meter quantizes in 0.01 A steps, so a hard threshold makes the
  // efficiency trace jump from zero to several g/W in one sample.
  const gate = smoothstep(
    EFFICIENCY_GATE_START_W,
    EFFICIENCY_GATE_FULL_W,
    sample.power,
  );
  return (Math.max(0, sample.thrustG) / sample.power) * gate;
}
export function efficiencySeries(samples: Sample[], start = 0) {
  // Pair raw readings before applying any graphical interpolation.
  const batteryTimes = samples.map((sample) => metricTimeMs(sample, "power"));
  return samples.slice(start).map((sample) => {
    if (sample.power === undefined) return undefined;
    const index = upperBound(batteryTimes, metricTimeMs(sample, "thrustG")) - 1;
    return chartEfficiency({
      thrustG: sample.thrustG,
      power: samples[index]?.power,
    });
  });
}
export function measurementValue(
  sample: Sample | undefined,
  key: Metric,
  motor: number | undefined,
  unit: LoadUnit,
) {
  if (!sample) return undefined;
  let value: number | undefined;
  if (key === "throttle") value = sample.throttle;
  else if (key === "voltage") value = sample.voltage;
  else if (key === "current") value = sample.current;
  else if (key === "power") value = sample.power;
  else if (key === "thrustG")
    value =
      sample.thrustG === undefined
        ? undefined
        : sample.thrustG * loadUnits[unit].factor;
  else if (key === "efficiency") value = chartEfficiency(sample);
  else if (key === "rpm") {
    const rpm = sample.rpm?.[motor ?? -1];
    value = rpm === undefined ? undefined : rpm / 1000;
  } else value = sample.escTemperature?.[motor ?? -1];
  return value !== undefined && Number.isFinite(value) ? value : undefined;
}
export function metricTimeMs(sample: Sample, key: Metric) {
  if (key === "thrustG" || key === "efficiency")
    return sample.hxTimeMs ?? sample.t;
  if (key === "voltage" || key === "current" || key === "power")
    return sample.batteryTimeMs ?? sample.t;
  if (isMotorMetric(key)) return sample.motorTelemetryTimeMs ?? sample.t;
  return sample.commandIssuedMs ?? sample.t;
}
// Smooth only chart coordinates. Balance each pair by elapsed time so a
// linear ramp survives uneven sampling. Shrink symmetrically at boundaries.
export function smoothTrace(points: PlottedPoint[], radius: number, start = 0) {
  if (radius <= 1) return;
  const raw = (index: number) => points[index].rawValue ?? points[index].value;
  const weights = Array.from({ length: radius + 1 }, (_, k) =>
    Math.exp(-2 * (k / radius) ** 2),
  );
  for (let i = Math.max(1, start); i < points.length - 1; i++) {
    const center = points[i];
    center.rawValue ??= center.value;
    let correction = 0,
      total = 1;
    for (let k = 1; k <= radius && k <= i && i + k < points.length; k++) {
      const first = points[i - k + 1],
        right = points[i + k];
      if (first.gap || first.hold || right.gap || right.hold) break;
      const leftDt = center.seconds - points[i - k].seconds;
      const rightDt = right.seconds - center.seconds;
      if (leftDt < 0 || rightDt < 0) break;
      const span = leftDt + rightDt;
      const fraction = span ? leftDt / span : 0.5;
      const pair = raw(i - k) * (1 - fraction) + raw(i + k) * fraction;
      correction += 2 * weights[k] * (pair - center.rawValue);
      total += 2 * weights[k];
    }
    center.value = center.rawValue + correction / total;
  }
}

// Monotone Hermite segments cannot overshoot the displayed endpoints.
export function curveControls(points: readonly PlottedPoint[], i: number) {
  const a = points[i - 1],
    b = points[i];
  const dt = b.seconds - a.seconds;
  const slope = (b.value - a.value) / dt;
  function tangent(index: number) {
    const left = points[index - 1],
      center = points[index],
      right = points[index + 1];
    if (
      !left ||
      !right ||
      center.hold ||
      center.gap ||
      right.hold ||
      right.gap ||
      left.seconds >= center.seconds ||
      right.seconds <= center.seconds
    )
      return slope;
    const before =
      (center.value - left.value) / (center.seconds - left.seconds);
    const after =
      (right.value - center.value) / (right.seconds - center.seconds);
    return before * after <= 0 ? 0 : (2 * before * after) / (before + after);
  }
  return [
    a.value + (tangent(i - 1) * dt) / 3,
    b.value - (tangent(i) * dt) / 3,
  ] as const;
}

export function curveValue(points: readonly PlottedPoint[], seconds: number) {
  if (!points.length || seconds < points[0].seconds) return undefined;
  let low = 0,
    high = points.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (points[mid].seconds <= seconds) low = mid + 1;
    else high = mid;
  }
  const a = points[low - 1],
    b = points[low];
  if (seconds === a.seconds || !b) return a.value;
  if (b.gap) return undefined;
  if (b.hold) return a.value;
  const t = (seconds - a.seconds) / (b.seconds - a.seconds);
  if (!b.controls) return a.value + (b.value - a.value) * t;
  const u = 1 - t;
  return (
    u * u * u * a.value +
    3 * u * u * t * b.controls[0] +
    3 * u * t * t * b.controls[1] +
    t * t * t * b.value
  );
}

function valueAtTime(
  series: ChartSeries,
  timeMs: number,
  key: Metric,
  motor: number | undefined,
) {
  const curve = series._curves?.find(
    (c) => c.metric === key && c.motor === motor,
  );
  if (!curve || timeMs > (curve.endMs ?? Infinity)) return undefined;
  return curveValue(curve.points, timeMs / 1000);
}

export function plotSeries(
  item: ChartSeries,
  seriesIndex: number,
  active: Metric[],
  unit: LoadUnit,
  smooth: number,
  previous?: ChartSeries,
) {
  const edges = throttleEdges(item.samples);
  const curves: PlottedCurve[] = [];
  for (const metric of active) {
    for (const motor of isMotorMetric(metric)
      ? (item.motors ?? [])
      : [undefined]) {
      // Recording only appends samples. Retain the settled prefix and
      // rebuild the filter radius plus two points for the cubic tangents.
      const prior = previous?._curves?.find(
        (c) => c.metric === metric && c.motor === motor,
      );
      const points = prior?.points.slice(0, -(smooth + 2)) ?? [];
      const start = points.length;
      const last = points.at(-1);
      let gap = !last,
        endMs = last ? metricTimeMs(item.samples[last.sampleIndex], metric) : 0;
      const firstSample = last ? last.sampleIndex + 1 : 0;
      const efficiency =
        metric === "efficiency"
          ? efficiencySeries(item.samples, firstSample)
          : undefined;
      for (let i = firstSample; i < item.samples.length; i++) {
        const sample = item.samples[i];
        const value =
          metric === "efficiency"
            ? efficiency?.[i - firstSample]
            : measurementValue(sample, metric, motor, unit);
        if (value === undefined || !Number.isFinite(value)) {
          gap = true;
          continue;
        }
        const ms = metricTimeMs(sample, metric);
        const prev = points.at(-1);
        const seconds = ms / 1000;
        if (!gap && prev?.seconds === seconds && prev.rawValue === value)
          continue;
        const hold =
          metric === "throttle" || edges[upperBound(edges, endMs)] <= ms;
        points.push({
          seconds,
          value,
          metric,
          motor,
          seriesIndex,
          rawValue: value,
          sampleIndex: i,
          gap,
          hold,
        });
        endMs = ms;
        gap = false;
      }
      if (!points.length) continue;
      if (smooth && metric !== "throttle") {
        smoothTrace(points, smooth, start);
        for (let i = Math.max(1, start); i < points.length; i++) {
          const point = points[i],
            prev = points[i - 1];
          if (
            !point.gap &&
            !point.hold &&
            point.seconds > prev.seconds &&
            point.value !== prev.value
          )
            point.controls = curveControls(points, i);
        }
      }
      curves.push({
        key: item.id + "-" + metric + "-" + motor,
        metric,
        motor,
        seriesIndex,
        points,
        endMs,
      });
    }
  }
  return { ...item, _curves: curves };
}
export function formatMeasurement(value: number | undefined, key: Metric) {
  if (value === undefined) return "—";
  const digits = key === "throttle" ? 1 : key === "escTemp" ? 0 : 2;
  return value.toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}
export function percentDifference(
  value: number | undefined,
  baseline: number | undefined,
) {
  if (
    value === undefined ||
    baseline === undefined ||
    baseline === 0 ||
    !Number.isFinite(value / baseline)
  )
    return undefined;
  return ((value - baseline) / Math.abs(baseline)) * 100;
}
type PixelScale = (value: number) => number | undefined;
type PlotAreaBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};
type PlotScaleProbeState = {
  surface?: Element;
  plotArea?: PlotAreaBox;
  xScale?: PixelScale;
  yScales: Partial<Record<Metric, PixelScale>>;
};
export type PlottedPoint = {
  rawValue?: number;
  hold?: boolean;
  gap?: boolean;
  controls?: readonly [number, number];
  seconds: number;
  value: number;
  seriesIndex: number;
  sampleIndex: number;
  metric: Metric;
  motor?: number;
};
export type PlottedCurve = {
  endMs?: number;
  key: string;
  metric: Metric;
  seriesIndex: number;
  motor?: number;
  points: readonly PlottedPoint[];
};
export type NearestPlotPoint = {
  curve: PlottedCurve;
  point: PlottedPoint;
  x: number;
  y: number;
};
export function nearestPlottedPoint(
  curves: readonly PlottedCurve[],
  pointerX: number,
  pointerY: number,
  xScale: PixelScale,
  yScale: (metric: Metric) => PixelScale | undefined,
  plotArea?: PlotAreaBox,
): NearestPlotPoint | undefined {
  let nearest: NearestPlotPoint | undefined;
  let nearestDistance = Infinity;
  for (const curve of curves) {
    const scaleY = yScale(curve.metric);
    if (!scaleY) continue;
    for (const point of curve.points) {
      const x = xScale(point.seconds);
      const y = scaleY(point.value);
      if (
        typeof x !== "number" ||
        typeof y !== "number" ||
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        (plotArea &&
          (x < plotArea.x ||
            x > plotArea.x + plotArea.width ||
            y < plotArea.y ||
            y > plotArea.y + plotArea.height))
      )
        continue;
      const dx = x - pointerX;
      const dy = y - pointerY;
      const distance = dx * dx + dy * dy;
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = { curve, point, x, y };
      }
    }
  }
  return nearest;
}
type CanvasHover = {
  seconds: number;
  pointerY: number;
  tipLeft: number;
  tipTop: number;
  placeLeft: boolean;
};
const CANVAS_PADDING = { left: 12, right: 12, top: 10, bottom: 22 };
function CanvasChart({
  series,
  active,
  plottedCurves,
  fullTimeRange,
  zoom,
  hover,
  probeRef,
  onPointerMove,
  onPointerLeave,
  onPin,
}: {
  series: ChartSeries[];
  active: Metric[];
  plottedCurves: readonly PlottedCurve[];
  fullTimeRange: TimeRange | undefined;
  zoom?: TimeRange;
  hover?: CanvasHover;
  probeRef: { current: PlotScaleProbeState };
  onPointerMove: (event: ReactPointerEvent<HTMLCanvasElement>) => void;
  onPointerLeave: () => void;
  onPin: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState(0);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => setSize((n) => n + 1));
    observer.observe(canvasRef.current!);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const effectiveZoom =
      zoom && fullTimeRange ? clampTimeRange(zoom, fullTimeRange) : undefined;
    const canvas = canvasRef.current;
    if (!canvas || !fullTimeRange) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    const dpr = Math.max(1, window.devicePixelRatio || 1);
    // Resizing resets the drawing buffer, even if the dimensions are unchanged.
    const width = Math.round(rect.width * dpr);
    const height = Math.round(rect.height * dpr);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, rect.width, rect.height);

    const style = getComputedStyle(canvas);
    const fontFamily = style.fontFamily || "sans-serif";
    const border = style.getPropertyValue("--border").trim() || "#333";
    const muted = style.getPropertyValue("--muted").trim() || "#888";
    const pad = CANVAS_PADDING;
    const plotWidth = rect.width - pad.left - pad.right;
    const plotHeight = rect.height - pad.top - pad.bottom;
    if (plotWidth <= 0 || plotHeight <= 0) return;

    const domain = effectiveZoom ?? fullTimeRange;
    const span = domain[1] - domain[0];
    if (!(span > 0)) return;
    const xScale = (seconds: number) =>
      pad.left + ((seconds - domain[0]) / span) * plotWidth;

    const bounds: Partial<Record<Metric, [number, number]>> = {};
    for (const curve of plottedCurves) {
      const range = (bounds[curve.metric] ??= [Infinity, -Infinity]);
      for (const point of curve.points) {
        range[0] = Math.min(range[0], point.rawValue ?? point.value);
        range[1] = Math.max(range[1], point.rawValue ?? point.value);
      }
    }
    const yScales: Partial<Record<Metric, PixelScale>> = {};
    for (const key of active) {
      let minimum: number;
      let maximum: number;
      if (key === "throttle") {
        minimum = 0;
        maximum = 100;
      } else {
        const range = bounds[key];
        if (!range) continue;
        [minimum, maximum] = range;
        const valueSpan = maximum - minimum;
        if (valueSpan <= 0) {
          minimum -= 1;
          maximum += 1;
        } else {
          minimum -= valueSpan * 0.05;
          maximum += valueSpan * 0.05;
        }
      }
      yScales[key] = (value: number) =>
        pad.top +
        plotHeight -
        ((value - minimum) / (maximum - minimum || 1)) * plotHeight;
    }
    probeRef.current = {
      surface: canvas,
      plotArea: {
        x: pad.left,
        y: pad.top,
        width: plotWidth,
        height: plotHeight,
      },
      xScale,
      yScales,
    };

    context.strokeStyle = border;
    context.lineWidth = 1;
    context.globalAlpha = 0.65;
    for (let i = 0; i <= 4; i++) {
      const lineY = pad.top + (plotHeight * i) / 4;
      context.beginPath();
      context.moveTo(pad.left, lineY);
      context.lineTo(pad.left + plotWidth, lineY);
      context.stroke();
      const lineX = pad.left + (plotWidth * i) / 4;
      context.beginPath();
      context.moveTo(lineX, pad.top);
      context.lineTo(lineX, pad.top + plotHeight);
      context.stroke();
    }

    context.globalAlpha = 1;
    context.fillStyle = muted;
    context.font = `10px ${fontFamily}`;
    context.textAlign = "center";
    context.textBaseline = "bottom";
    const tickDigits = span < 1 ? 3 : span < 10 ? 2 : 1;
    for (let i = 0; i <= 4; i++) {
      const seconds = domain[0] + (span * i) / 4;
      context.textAlign = i === 0 ? "left" : i === 4 ? "right" : "center";
      context.fillText(
        `${seconds.toFixed(tickDigits)}s`,
        pad.left + (plotWidth * i) / 4,
        rect.height - 4,
      );
    }

    for (const { metric, seriesIndex, points } of plottedCurves) {
      const yScale = yScales[metric];
      if (!yScale || !points.length) continue;
      const pattern = chartPattern(seriesIndex);
      context.save();
      context.beginPath();
      context.rect(pad.left, pad.top, plotWidth, plotHeight);
      context.clip();
      context.strokeStyle = metrics[metric].color;
      context.lineWidth = 1.8;
      context.lineJoin = "round";
      context.lineCap = "round";
      context.setLineDash(
        pattern.dash ? pattern.dash.split(" ").map(Number) : [],
      );
      context.beginPath();
      let previousX = 0,
        previousY = 0;
      for (const point of points) {
        const x = xScale(point.seconds),
          y = yScale(point.value)!;
        if (point.gap) context.moveTo(x, y);
        else if (point.controls) {
          const h = (x - previousX) / 3;
          context.bezierCurveTo(
            previousX + h,
            yScale(point.controls[0])!,
            x - h,
            yScale(point.controls[1])!,
            x,
            y,
          );
        } else {
          if (point.hold) context.lineTo(x, previousY);
          context.lineTo(x, y);
        }
        previousX = x;
        previousY = y;
      }
      context.stroke();
      context.restore();
    }
  }, [active, zoom, fullTimeRange, plottedCurves, probeRef, size]);

  // Hover only redraws the transparent cursor layer.
  useLayoutEffect(() => {
    const overlay = overlayRef.current,
      base = canvasRef.current;
    if (!overlay || !base) return;
    if (overlay.width !== base.width) overlay.width = base.width;
    if (overlay.height !== base.height) overlay.height = base.height;
    const context = overlay.getContext("2d");
    if (!context) return;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, overlay.width, overlay.height);
    const { xScale, yScales, plotArea } = probeRef.current;
    if (hover && xScale && plotArea) {
      const muted = getComputedStyle(base).getPropertyValue("--muted").trim();
      const pad = CANVAS_PADDING,
        plotHeight = plotArea.height,
        plotWidth = plotArea.width;
      const hoverX = xScale(hover.seconds)!;
      const hoverY = Math.max(
        pad.top,
        Math.min(pad.top + plotHeight, hover.pointerY),
      );
      context.strokeStyle = muted;
      context.lineWidth = 1;
      context.setLineDash([3, 3]);
      context.beginPath();
      context.moveTo(hoverX, pad.top);
      context.lineTo(hoverX, pad.top + plotHeight);
      context.moveTo(pad.left, hoverY);
      context.lineTo(pad.left + plotWidth, hoverY);
      context.stroke();
      context.setLineDash([]);
      const timeMs = hover.seconds * 1000;
      for (const curve of plottedCurves) {
        const value = valueAtTime(
          series[curve.seriesIndex],
          timeMs,
          curve.metric,
          curve.motor,
        );
        const y =
          value === undefined ? undefined : yScales[curve.metric]?.(value);
        if (y === undefined) continue;
        context.beginPath();
        context.arc(hoverX, y, 3, 0, Math.PI * 2);
        context.fillStyle = metrics[curve.metric].color;
        context.fill();
        context.lineWidth = 1.5;
        context.strokeStyle = "#fff";
        context.stroke();
      }
    }
  }, [zoom, fullTimeRange, hover, plottedCurves, probeRef, series, size]);

  return (
    <>
      <canvas
        ref={canvasRef}
        className="live-canvas"
        role="img"
        aria-label="Measurements chart"
        onPointerMove={onPointerMove}
        onPointerLeave={onPointerLeave}
        onClick={(event) => {
          event.stopPropagation();
          onPin();
        }}
      />
      <canvas aria-hidden="true" className="chart-crosshair" ref={overlayRef} />
    </>
  );
}
type TooltipProps = {
  active?: boolean;
  label?: string | number;
  payload?: ReadonlyArray<{ payload?: { seconds?: number } }>;
  series: ChartSeries[];
  activeMetrics: Metric[];
  unit: LoadUnit;
};
function ChartTooltip({
  active,
  label,
  payload,
  series,
  activeMetrics,
  unit,
}: TooltipProps) {
  const seconds = Number(label ?? payload?.[0]?.payload?.seconds);
  if (!active || !Number.isFinite(seconds)) return null;
  const timeMs = seconds * 1000;
  const motors = Array.from(
    new Set(series.flatMap((s) => s.motors ?? [])),
  ).sort((a, b) => a - b);
  const numberedMotors = motors.length > 1;
  const motorMetrics = activeMetrics.filter(isMotorMetric);
  const baseRows: Array<{ metric: Metric; motor?: number }> = [
    ...activeMetrics
      .filter((metric) => !isMotorMetric(metric))
      .map((metric) => ({ metric, motor: undefined })),
    ...motors.flatMap((motor) =>
      motorMetrics.map((metric) => ({ metric, motor })),
    ),
  ];
  const rows = baseRows
    .map((row) => ({
      ...row,
      values: series.map((s) => valueAtTime(s, timeMs, row.metric, row.motor)),
    }))
    .filter((row) => row.values.some((value) => value !== undefined));
  if (!rows.length) return null;
  return (
    <div className="chart-tooltip">
      <div className="tooltip-time">{seconds.toFixed(3)} s</div>
      <div className="tooltip-legend">
        {series.map((s, index) => {
          const pattern = chartPattern(index);
          return (
            <div className="tooltip-legend-row" key={s.id}>
              <svg
                className="tooltip-line-key"
                width="26"
                height="8"
                viewBox="0 0 26 8"
                aria-hidden="true"
              >
                <line
                  x1="0"
                  y1="4"
                  x2="26"
                  y2="4"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeDasharray={pattern.dash}
                />
              </svg>
              {series.length > 1 && (
                <span className="tooltip-order">#{index + 1}</span>
              )}
              <span className="tooltip-note">{seriesLabel(s)}</span>
            </div>
          );
        })}
      </div>
      <table className="tooltip-table">
        <thead>
          <tr>
            <th>Measurement</th>
            {series.map((s, index) => (
              <th key={s.id}>
                {series.length === 1
                  ? "Value"
                  : index === 0
                    ? "#1 base"
                    : `#${index + 1} Δ`}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ metric, motor, values }) => {
            const motorLabel =
              motor === undefined ? "" : numberedMotors ? ` ${motor + 1}` : "";
            const baseline = values[0];
            return (
              <tr key={`${metric}-${motor ?? ""}`}>
                <th>
                  <span className="tooltip-metric-label">
                    <span
                      className="tooltip-metric-key"
                      style={{ backgroundColor: metrics[metric].color }}
                      aria-hidden="true"
                    />
                    <span>
                      {metrics[metric].label}
                      {motorLabel} ({metricUnit(metric, unit)})
                    </span>
                  </span>
                </th>
                {values.map((value, index) => {
                  const delta =
                    index === 0
                      ? undefined
                      : percentDifference(value, baseline);
                  const neutral = delta !== undefined && Math.abs(delta) < 0.05;
                  return (
                    <td key={series[index].id}>
                      <strong>{formatMeasurement(value, metric)}</strong>
                      {index > 0 && (
                        <small
                          className={
                            delta === undefined || neutral
                              ? ""
                              : delta > 0
                                ? "delta-up"
                                : delta < 0
                                  ? "delta-down"
                                  : ""
                          }
                        >
                          {delta === undefined
                            ? "—"
                            : neutral
                              ? "0.0%"
                              : `${delta > 0 ? "+" : ""}${delta.toFixed(1)}%`}
                        </small>
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
export function pointerDelta(
  curve: PlottedCurve,
  point: PlottedPoint,
  pinnedSeconds: number,
) {
  const baseline =
    pinnedSeconds > (curve.endMs ?? Infinity) / 1000
      ? undefined
      : curveValue(curve.points, pinnedSeconds);
  return {
    deltaMs: (point.seconds - pinnedSeconds) * 1000,
    deltaPercent: percentDifference(point.value, baseline),
  };
}
function signedDelta(value: number | undefined, unit: string) {
  if (value === undefined) return "—";
  const rounded = Number(value.toFixed(1));
  return (rounded > 0 ? "+" : "") + rounded.toFixed(1) + unit;
}
type FreePointerSample = {
  deltaMs: number;
  deltaPercent?: number;
  key: string;
  x: number;
  y: number;
  seriesIndex: number;
  metric: Metric;
  motor?: number;
  value: number;
  seconds: number;
  placeLeft: boolean;
  placeBelow: boolean;
};
function ChartPointerTip({
  pointer,
  seriesCount,
  numberedMotors,
  unit,
}: {
  pointer: FreePointerSample;
  seriesCount: number;
  numberedMotors: boolean;
  unit: LoadUnit;
}) {
  const color = metrics[pointer.metric].color;
  const motorLabel =
    pointer.motor === undefined
      ? ""
      : numberedMotors
        ? ` ${pointer.motor + 1}`
        : "";
  const transform = `translate(${
    pointer.placeLeft ? "calc(-100% - 10px)" : "10px"
  }, ${pointer.placeBelow ? "10px" : "calc(-100% - 10px)"})`;
  return (
    <>
      <span
        className="chart-pointer-marker"
        style={{ left: pointer.x, top: pointer.y, backgroundColor: color }}
        aria-hidden="true"
      />
      <div
        className="chart-pointer-tooltip"
        style={{ left: pointer.x, top: pointer.y, transform }}
        aria-hidden="true"
      >
        <span
          className="chart-pointer-key"
          style={{ backgroundColor: color }}
        />
        <strong>
          {formatMeasurement(pointer.value, pointer.metric)}
          <small>{metricUnit(pointer.metric, unit)}</small>
        </strong>
        <span className="chart-pointer-meta">
          {seriesCount > 1 ? `#${pointer.seriesIndex + 1} ` : ""}
          {metrics[pointer.metric].label}
          {motorLabel} · {pointer.seconds.toFixed(3)} s
        </span>
        <span className="chart-pointer-meta chart-pointer-delta">
          Δ {signedDelta(pointer.deltaPercent, "%")} · Δt{" "}
          {signedDelta(pointer.deltaMs, " ms")}
        </span>
      </div>
    </>
  );
}
export const MeasurementsChart = memo(function MeasurementsChart({
  series,
  selected,
  unit,
  live = false,
  smooth = 0,
  zoom,
  onZoomChange,
  resetKey,
}: {
  series: ChartSeries[];
  selected: Metric[];
  unit: LoadUnit;
  live?: boolean;
  smooth?: number;
  zoom?: TimeRange;
  onZoomChange?: (range: TimeRange | undefined) => void;
  resetKey?: string;
}) {
  const chartRef = useRef<HTMLDivElement>(null);
  const scaleProbeRef = useRef<PlotScaleProbeState>({ yScales: {} });
  const pinnedRef = useRef(false);
  const [pinned, setPinned] = useState(false);
  const [freePointer, setFreePointer] = useState<FreePointerSample>();
  const [canvasHover, setCanvasHover] = useState<CanvasHover>();
  const seriesKey = `${series.map((item) => item.id).join("\u0000")}\u0000${resetKey ?? ""}`;
  const active = useMemo(
    () =>
      metricOrder.filter(
        (key) =>
          selected.includes(key) &&
          (!isMotorMetric(key) || series.some((s) => s.motors?.length)),
      ),
    [series, selected],
  );
  const cache = useRef<{ key: string; items: ChartSeries[] } | undefined>(
    undefined,
  );
  const cacheKey = JSON.stringify([
    seriesKey,
    active,
    unit,
    smooth,
    series.map((s) => s.motors),
  ]);
  const renderedSeries = useMemo(
    () =>
      series.map((item, index) => {
        const prev =
          live && cache.current?.key === cacheKey
            ? cache.current.items[index]
            : undefined;
        const n = prev?.samples.length ?? 0;
        const append =
          prev &&
          n &&
          item.samples.length >= n &&
          item.samples[0] === prev.samples[0] &&
          item.samples[n - 1] === prev.samples[n - 1];
        return plotSeries(
          item,
          index,
          active,
          unit,
          smooth,
          append ? prev : undefined,
        );
      }),
    [series, active, unit, smooth, live, cacheKey],
  );
  useLayoutEffect(() => {
    cache.current = live ? { key: cacheKey, items: renderedSeries } : undefined;
  }, [live, cacheKey, renderedSeries]);
  const motorNumbers = useMemo(
    () =>
      Array.from(new Set(renderedSeries.flatMap((s) => s.motors ?? []))).sort(
        (a, b) => a - b,
      ),
    [renderedSeries],
  );
  const numberedMotors = motorNumbers.length > 1;
  const plottedCurves = useMemo(
    () => renderedSeries.flatMap((s) => s._curves),
    [renderedSeries],
  );
  const fullTimeRange = useMemo(
    () => chartTimeRange(series, active),
    [series, active],
  );
  const effectiveZoom =
    zoom && fullTimeRange ? clampTimeRange(zoom, fullTimeRange) : undefined;
  const trackPinnedPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pinnedRef.current) return;
    const chart = chartRef.current;
    const probe = scaleProbeRef.current;
    const surface = probe.surface;
    const area = probe.plotArea;
    const xScale = probe.xScale;
    if (!chart || !surface || !area || !xScale) {
      setFreePointer(undefined);
      return;
    }
    const surfaceRect = surface.getBoundingClientRect();
    const pointerX = event.clientX - surfaceRect.left;
    const pointerY = event.clientY - surfaceRect.top;
    if (
      pointerX < area.x ||
      pointerX > area.x + area.width ||
      pointerY < area.y ||
      pointerY > area.y + area.height
    ) {
      setFreePointer(undefined);
      return;
    }
    const nearest = nearestPlottedPoint(
      plottedCurves,
      pointerX,
      pointerY,
      xScale,
      (metric) => probe.yScales[metric],
      area,
    );
    if (!nearest) {
      setFreePointer(undefined);
      return;
    }
    const chartRect = chart.getBoundingClientRect();
    const rightRoom = area.x + area.width - nearest.x;
    const leftRoom = nearest.x - area.x;
    if (!canvasHover) return;
    const next: FreePointerSample = {
      ...pointerDelta(nearest.curve, nearest.point, canvasHover.seconds),
      key: `${nearest.curve.key}:${nearest.point.sampleIndex}`,
      x: surfaceRect.left - chartRect.left + nearest.x,
      y: surfaceRect.top - chartRect.top + nearest.y,
      seriesIndex: nearest.curve.seriesIndex,
      metric: nearest.curve.metric,
      motor: nearest.curve.motor,
      value: nearest.point.value,
      seconds: nearest.point.seconds,
      placeLeft: rightRoom < 192 && leftRoom > rightRoom,
      placeBelow: nearest.y - area.y < 78,
    };
    setFreePointer((current) =>
      current?.key === next.key &&
      current.x === next.x &&
      current.y === next.y &&
      current.deltaPercent === next.deltaPercent &&
      current.placeLeft === next.placeLeft &&
      current.placeBelow === next.placeBelow
        ? current
        : next,
    );
  };
  const trackCanvasPointer = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (pinnedRef.current) return;
    const chart = chartRef.current;
    const probe = scaleProbeRef.current;
    const surface = probe.surface;
    const area = probe.plotArea;
    const view = effectiveZoom ?? fullTimeRange;
    if (!chart || !surface || !area || !view) {
      setCanvasHover(undefined);
      return;
    }
    const surfaceRect = surface.getBoundingClientRect();
    const chartRect = chart.getBoundingClientRect();
    const pointerX = event.clientX - surfaceRect.left;
    const pointerY = event.clientY - surfaceRect.top;
    if (
      pointerX < area.x ||
      pointerX > area.x + area.width ||
      pointerY < area.y ||
      pointerY > area.y + area.height
    ) {
      setCanvasHover(undefined);
      return;
    }
    const anchor = Math.max(0, Math.min(1, (pointerX - area.x) / area.width));
    const seconds = view[0] + anchor * (view[1] - view[0]);
    const localLeft = surfaceRect.left - chartRect.left + area.x;
    const localRight = localLeft + area.width;
    const localTop = surfaceRect.top - chartRect.top + area.y;
    const placeLeft = pointerX > area.x + area.width * 0.55;
    const next: CanvasHover = {
      seconds,
      pointerY,
      tipLeft: placeLeft ? localRight - 8 : localLeft + 8,
      tipTop: localTop + 8,
      placeLeft,
    };
    setCanvasHover((current) =>
      current?.seconds === next.seconds &&
      current.pointerY === next.pointerY &&
      current.tipLeft === next.tipLeft &&
      current.tipTop === next.tipTop &&
      current.placeLeft === next.placeLeft
        ? current
        : next,
    );
  };
  function pinCanvasSample() {
    if (pinnedRef.current || !canvasHover) return;
    pinnedRef.current = true;
    setFreePointer(undefined);
    setPinned(true);
  }
  const releasePin = () => {
    if (!pinnedRef.current) return;
    pinnedRef.current = false;
    setFreePointer(undefined);
    setCanvasHover(undefined);
    setPinned(false);
  };
  useEffect(() => {
    pinnedRef.current = false;
    setFreePointer(undefined);
    setCanvasHover(undefined);
    setPinned(false);
  }, [zoom, seriesKey, live]);
  const activeKey = active.join("\u0000");
  useEffect(() => {
    setFreePointer(undefined);
  }, [activeKey, seriesKey, smooth, unit]);
  const hasSamples = renderedSeries.some((s) => s.samples.length);
  const isCanvas = hasSamples;
  const canvasZoomRef = useRef({
    fullRange: fullTimeRange,
    range: effectiveZoom,
    onChange: onZoomChange,
    onInteract: releasePin,
  });
  canvasZoomRef.current = {
    fullRange: fullTimeRange,
    range: effectiveZoom,
    onChange: onZoomChange,
    onInteract: releasePin,
  };
  useEffect(() => {
    const container = chartRef.current;
    if (!container || !isCanvas || !onZoomChange) return;
    const wheel = (event: WheelEvent) => {
      const state = canvasZoomRef.current;
      const probe = scaleProbeRef.current;
      const onChange = state.onChange;
      if (!state.fullRange || !onChange || !probe.surface || !probe.plotArea)
        return;
      const delta =
        Math.abs(event.deltaY) >= Math.abs(event.deltaX)
          ? event.deltaY
          : event.deltaX;
      if (!delta) return;
      const current = state.range ?? state.fullRange;
      const currentSpan = current[1] - current[0];
      const fullSpan = state.fullRange[1] - state.fullRange[0];
      const rect = probe.surface.getBoundingClientRect();
      const anchor =
        (event.clientX - rect.left - probe.plotArea.x) / probe.plotArea.width;
      const next = zoomTimeRange(
        current,
        state.fullRange,
        anchor,
        Math.exp(delta * ZOOM_WHEEL_SENSITIVITY),
      );
      if (!next && currentSpan >= fullSpan - 1e-9) return;
      event.preventDefault();
      state.onInteract();
      state.range = next ?? state.fullRange;
      onChange(next);
    };
    container.addEventListener("wheel", wheel, { passive: false });
    return () => container.removeEventListener("wheel", wheel);
  }, [isCanvas, onZoomChange]);
  return (
    <div
      className="chart"
      ref={chartRef}
      data-pinned={pinned ? "true" : undefined}
      onClick={() => {
        if (pinnedRef.current) releasePin();
      }}
    >
      {hasSamples && isCanvas ? (
        <CanvasChart
          series={renderedSeries}
          active={active}
          plottedCurves={plottedCurves}
          fullTimeRange={fullTimeRange}
          zoom={zoom}
          hover={canvasHover}
          probeRef={scaleProbeRef}
          onPointerMove={trackCanvasPointer}
          onPointerLeave={() => {
            if (!pinnedRef.current) setCanvasHover(undefined);
          }}
          onPin={pinCanvasSample}
        />
      ) : (
        <div className="empty-chart">
          No samples. Run a profile to record measurements.
        </div>
      )}
      {isCanvas && canvasHover && (
        <div
          className={`canvas-chart-tooltip${
            canvasHover.placeLeft ? " place-left" : ""
          }`}
          style={{
            left: canvasHover.tipLeft,
            top: canvasHover.tipTop,
          }}
        >
          <ChartTooltip
            active
            label={canvasHover.seconds}
            series={renderedSeries}
            activeMetrics={active}
            unit={unit}
          />
        </div>
      )}
      {pinned && hasSamples && (
        <>
          <div
            className="chart-pin-shield"
            aria-hidden="true"
            onPointerMove={trackPinnedPointer}
            onPointerLeave={() => setFreePointer(undefined)}
          />
          {freePointer && (
            <ChartPointerTip
              pointer={freePointer}
              seriesCount={renderedSeries.length}
              numberedMotors={numberedMotors}
              unit={unit}
            />
          )}
        </>
      )}
    </div>
  );
});
