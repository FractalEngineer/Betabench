import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  useActiveTooltipLabel,
  usePlotArea,
  useXAxisScale,
  useYAxisScale,
} from "recharts";
import type { MouseHandlerDataParam } from "recharts";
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
export const CHART_SMOOTH_WINDOW_MS = 250;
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
  showMotorTelemetry = false,
  smooth = false,
  onSmoothChange,
  zoomed = false,
  onResetZoom,
}: {
  selected: Metric[];
  onChange: (m: Metric[]) => void;
  unit: LoadUnit;
  showMotorTelemetry?: boolean;
  smooth?: boolean;
  onSmoothChange?: (value: boolean) => void;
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
              aria-label={`Show ${metrics[key].label}`}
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
          className="chart-smooth-toggle"
          title={`Centered ${CHART_SMOOTH_WINDOW_MS} ms average. Turn off to inspect timing. Future samples can make a rise appear up to ${CHART_SMOOTH_WINDOW_MS / 2} ms early.`}
        >
          <input
            type="checkbox"
            aria-label="Smooth sensor traces"
            checked={smooth}
            onChange={(e) => onSmoothChange(e.target.checked)}
          />
          Smooth ({CHART_SMOOTH_WINDOW_MS} ms)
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
  _efficiency?: (number | undefined)[];
};
const seriesLabel = (series: ChartSeries) =>
  series.notes?.trim() || series.name;
const metricUnit = (key: Metric, unit: LoadUnit) =>
  key === "thrustG" ? unit : metrics[key].unit;
const EFFICIENCY_WINDOW_MS = 400;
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
function HorizontalZoom({
  containerRef,
  fullRange,
  range,
  onChange,
  onInteract,
}: {
  containerRef: { current: HTMLDivElement | null };
  fullRange: TimeRange | undefined;
  range: TimeRange | undefined;
  onChange?: (range: TimeRange | undefined) => void;
  onInteract: () => void;
}) {
  const plotArea = usePlotArea();
  const stateRef = useRef({ fullRange, range, onChange, onInteract });
  stateRef.current = { fullRange, range, onChange, onInteract };
  const plotX = plotArea?.x;
  const plotWidth = plotArea?.width;
  useEffect(() => {
    const container = containerRef.current;
    if (!container || plotX === undefined || !plotWidth) return;
    const wheel = (event: WheelEvent) => {
      const state = stateRef.current;
      if (!state.fullRange || !state.onChange) return;
      const delta =
        Math.abs(event.deltaY) >= Math.abs(event.deltaX)
          ? event.deltaY
          : event.deltaX;
      if (!delta) return;
      const current = state.range ?? state.fullRange;
      const currentSpan = current[1] - current[0];
      const fullSpan = state.fullRange[1] - state.fullRange[0];
      const rect = container.getBoundingClientRect();
      const anchor = (event.clientX - rect.left - plotX) / plotWidth;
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
      state.onChange(next);
    };
    container.addEventListener("wheel", wheel, { passive: false });
    return () => container.removeEventListener("wheel", wheel);
  }, [containerRef, plotX, plotWidth]);
  return null;
}
function lowerBound(values: number[], target: number) {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (values[middle] < target) low = middle + 1;
    else high = middle;
  }
  return low;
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
export function smoothValues(
  times: number[],
  values: (number | undefined)[],
  windowMs: number,
) {
  const result = values.slice();
  if (!(windowMs > 0)) return result;
  const valid = times
    .map((time, index) => {
      const value = values[index];
      return Number.isFinite(time) &&
        typeof value === "number" &&
        Number.isFinite(value)
        ? { time, value, index }
        : undefined;
    })
    .filter(
      (point): point is { time: number; value: number; index: number } =>
        point !== undefined,
    )
    .sort((a, b) => a.time - b.time);
  if (valid.length < 2) return result;
  const sortedTimes = valid.map((point) => point.time);
  const sortedValues = valid.map((point) => point.value);
  const half = windowMs / 2;
  const first = sortedTimes[0];
  const last = sortedTimes[sortedTimes.length - 1];
  for (const target of valid) {
    const start = Math.max(first, target.time - half);
    const end = Math.min(last, target.time + half);
    if (end <= start) {
      result[target.index] = target.value;
      continue;
    }
    const left = Math.max(0, upperBound(sortedTimes, start) - 1);
    const right = Math.max(left + 1, lowerBound(sortedTimes, end));
    let area = 0;
    let covered = 0;
    for (let i = left; i < right && i + 1 < sortedTimes.length; i++) {
      const startTime = sortedTimes[i];
      const endTime = sortedTimes[i + 1];
      if (endTime <= startTime) continue;
      const a = Math.max(start, startTime);
      const b = Math.min(end, endTime);
      if (b <= a) continue;
      const startValue = sortedValues[i];
      const endValue = sortedValues[i + 1];
      const valueA =
        startValue +
        ((endValue - startValue) * (a - startTime)) / (endTime - startTime);
      const valueB =
        startValue +
        ((endValue - startValue) * (b - startTime)) / (endTime - startTime);
      area += ((valueA + valueB) / 2) * (b - a);
      covered += b - a;
    }
    result[target.index] = covered > 0 ? area / covered : target.value;
  }
  return result;
}
export function smoothChartSamples(
  samples: Sample[],
  windowMs = CHART_SMOOTH_WINDOW_MS,
) {
  if (!(windowMs > 0) || samples.length < 2) return samples;
  const batteryTimes = samples.map((sample) => metricTimeMs(sample, "voltage"));
  const hxTimes = samples.map((sample) => metricTimeMs(sample, "thrustG"));
  const motorTimes = samples.map((sample) => metricTimeMs(sample, "rpm"));
  const voltage = smoothValues(
    batteryTimes,
    samples.map((sample) => sample.voltage),
    windowMs,
  );
  const current = smoothValues(
    batteryTimes,
    samples.map((sample) => sample.current),
    windowMs,
  );
  const power = smoothValues(
    batteryTimes,
    samples.map((sample) => sample.power),
    windowMs,
  );
  const thrustG = smoothValues(
    hxTimes,
    samples.map((sample) => sample.thrustG),
    windowMs,
  );
  const smoothChannel = (
    values: (sample: Sample) => (number | undefined)[] | undefined,
  ) => {
    const count = samples.reduce(
      (max, sample) => Math.max(max, values(sample)?.length ?? 0),
      0,
    );
    return Array.from({ length: count }, (_, motor) =>
      smoothValues(
        motorTimes,
        samples.map((sample) => values(sample)?.[motor]),
        windowMs,
      ),
    );
  };
  const rpm = smoothChannel((sample) => sample.rpm);
  const escTemperature = smoothChannel((sample) => sample.escTemperature);
  return samples.map((sample, index) => ({
    ...sample,
    voltage: voltage[index],
    current: current[index],
    power: power[index],
    thrustG: thrustG[index],
    rpm: sample.rpm?.map((_, motor) => rpm[motor]?.[index]),
    escTemperature: sample.escTemperature?.map(
      (_, motor) => escTemperature[motor]?.[index],
    ),
  }));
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
export function efficiencySeries(samples: Sample[]) {
  const powerSeries: ChartSeries = { id: "", name: "", samples };
  const times = samples.map((sample) => metricTimeMs(sample, "efficiency"));
  const raw = samples.map((sample, index) => {
    const power = interpolatedValue(
      powerSeries,
      times[index],
      "power",
      undefined,
      "g",
    );
    return chartEfficiency({ thrustG: sample.thrustG, power });
  });
  const order = samples
    .map((_, index) => index)
    .sort((a, b) => times[a] - times[b]);
  const sortedTimes = order.map((index) => times[index]);
  const counts = new Array<number>(samples.length + 1).fill(0);
  const sums = new Array<number>(samples.length + 1).fill(0);
  for (let i = 0; i < order.length; i++) {
    const value = raw[order[i]];
    counts[i + 1] = counts[i] + (value === undefined ? 0 : 1);
    sums[i + 1] = sums[i] + (value ?? 0);
  }
  const lower = (value: number) => {
    let low = 0;
    let high = sortedTimes.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (sortedTimes[middle] < value) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const upper = (value: number) => {
    let low = 0;
    let high = sortedTimes.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (sortedTimes[middle] <= value) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const half = EFFICIENCY_WINDOW_MS / 2;
  return samples.map((sample, index) => {
    if (sample.power === undefined || raw[index] === undefined)
      return undefined;
    const time = times[index];
    const start = lower(time - half);
    const end = upper(time + half);
    const count = counts[end] - counts[start];
    return count ? (sums[end] - sums[start]) / count : undefined;
  });
}
function measurementValue(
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
  return sample.t;
}
function interpolatedValue(
  series: ChartSeries,
  timeMs: number,
  key: Metric,
  motor: number | undefined,
  unit: LoadUnit,
) {
  const samples = series.samples;
  if (!samples.length) return undefined;
  const timeAt = (index: number) => metricTimeMs(samples[index], key);
  const valueAt = (index: number) =>
    key === "efficiency" && series._efficiency
      ? series._efficiency[index]
      : measurementValue(samples[index], key, motor, unit);
  if (timeMs <= timeAt(0)) return valueAt(0);
  if (timeMs >= timeAt(samples.length - 1)) return valueAt(samples.length - 1);
  let low = 0;
  let high = samples.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (timeAt(middle) < timeMs) low = middle + 1;
    else high = middle;
  }
  const start = valueAt(low - 1);
  const end = valueAt(low);
  if (key === "throttle") return timeMs < timeAt(low) ? start : end;
  if (start === undefined || end === undefined) return undefined;
  const startTime = timeAt(low - 1);
  const endTime = timeAt(low);
  const span = endTime - startTime;
  if (span <= 0) return end;
  const ratio = Math.max(0, Math.min(1, (timeMs - startTime) / span));
  return start + (end - start) * ratio;
}
function formatMeasurement(value: number | undefined, key: Metric) {
  if (value === undefined) return "—";
  const digits = key === "throttle" ? 1 : key === "escTemp" ? 0 : 2;
  return value.toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}
function percentDifference(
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
  seconds: number;
  value: number;
  seriesIndex: number;
  sampleIndex: number;
  metric: Metric;
  motor?: number;
};
export type PlottedCurve = {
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
function MetricScaleProbe({
  probeRef,
  metric,
}: {
  probeRef: { current: PlotScaleProbeState };
  metric: Metric;
}) {
  const yScale = useYAxisScale(metric);
  useLayoutEffect(() => {
    if (yScale) probeRef.current.yScales[metric] = yScale;
    return () => {
      delete probeRef.current.yScales[metric];
    };
  }, [metric, probeRef, yScale]);
  return null;
}
function PlotScaleProbe({
  probeRef,
  active,
  chartRef,
}: {
  probeRef: { current: PlotScaleProbeState };
  active: Metric[];
  chartRef: { current: HTMLDivElement | null };
}) {
  const plotArea = usePlotArea();
  const xScale = useXAxisScale();
  useLayoutEffect(() => {
    probeRef.current.surface =
      chartRef.current?.querySelector<SVGSVGElement>("svg.recharts-surface") ??
      undefined;
    probeRef.current.plotArea = plotArea
      ? {
          x: plotArea.x,
          y: plotArea.y,
          width: plotArea.width,
          height: plotArea.height,
        }
      : undefined;
    probeRef.current.xScale = xScale;
  }, [chartRef, plotArea, probeRef, xScale]);
  return active.map((metric) => (
    <MetricScaleProbe key={metric} metric={metric} probeRef={probeRef} />
  ));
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
  unit,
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
  unit: LoadUnit;
  fullTimeRange: TimeRange | undefined;
  zoom?: TimeRange;
  hover?: CanvasHover;
  probeRef: { current: PlotScaleProbeState };
  onPointerMove: (event: ReactPointerEvent<HTMLCanvasElement>) => void;
  onPointerLeave: () => void;
  onPin: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const effectiveZoom =
    zoom && fullTimeRange ? clampTimeRange(zoom, fullTimeRange) : undefined;

  useEffect(() => {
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

    const valuesByMetric: Partial<Record<Metric, number[]>> = {};
    for (const curve of plottedCurves) {
      const values = (valuesByMetric[curve.metric] ??= []);
      for (const point of curve.points)
        if (Number.isFinite(point.value)) values.push(point.value);
    }
    const yScales: Partial<Record<Metric, PixelScale>> = {};
    for (const key of active) {
      let minimum: number;
      let maximum: number;
      if (key === "throttle") {
        minimum = 0;
        maximum = 100;
      } else {
        const values = valuesByMetric[key];
        if (!values?.length) continue;
        minimum = Math.min(...values);
        maximum = Math.max(...values);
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

    const strokeSeries = (
      points: Array<{ seconds: number; value: number | undefined }>,
      metric: Metric,
      seriesIndex: number,
    ) => {
      const yScale = yScales[metric];
      if (!yScale || points.length < 2) return;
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
      let drawing = false;
      let previousY = 0;
      for (const point of points) {
        const px = xScale(point.seconds);
        const py = point.value === undefined ? undefined : yScale(point.value);
        if (py === undefined || !Number.isFinite(px)) {
          drawing = false;
          continue;
        }
        if (drawing) {
          if (metric === "throttle") context.lineTo(px, previousY);
          context.lineTo(px, py);
        } else context.moveTo(px, py);
        previousY = py;
        drawing = true;
      }
      context.stroke();
      context.restore();
    };

    for (let seriesIndex = 0; seriesIndex < series.length; seriesIndex++) {
      const item = series[seriesIndex];
      for (const key of active.filter((metric) => !isMotorMetric(metric))) {
        strokeSeries(
          item.samples.map((sample, sampleIndex) => ({
            seconds: metricTimeMs(sample, key) / 1000,
            value:
              key === "efficiency" && item._efficiency
                ? item._efficiency[sampleIndex]
                : measurementValue(sample, key, undefined, unit),
          })),
          key,
          seriesIndex,
        );
      }
      const motorKeys = active.filter(isMotorMetric);
      for (const motor of item.motors ?? []) {
        for (const key of motorKeys) {
          strokeSeries(
            item.samples.map((sample) => ({
              seconds: metricTimeMs(sample, key) / 1000,
              value: measurementValue(sample, key, motor, unit),
            })),
            key,
            seriesIndex,
          );
        }
      }
    }

    if (hover) {
      const hoverX = xScale(hover.seconds);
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
      for (const item of series) {
        for (const key of active) {
          const yScale = yScales[key];
          if (!yScale) continue;
          if (isMotorMetric(key)) {
            for (const motor of item.motors ?? []) {
              const value = interpolatedValue(item, timeMs, key, motor, unit);
              if (value === undefined) continue;
              const y = yScale(value);
              if (y === undefined) continue;
              context.beginPath();
              context.arc(hoverX, y, 3, 0, Math.PI * 2);
              context.fillStyle = metrics[key].color;
              context.fill();
              context.lineWidth = 1.5;
              context.strokeStyle = "#fff";
              context.stroke();
            }
          } else {
            const value = interpolatedValue(item, timeMs, key, undefined, unit);
            if (value === undefined) continue;
            const y = yScale(value);
            if (y === undefined) continue;
            context.beginPath();
            context.arc(hoverX, y, 3, 0, Math.PI * 2);
            context.fillStyle = metrics[key].color;
            context.fill();
            context.lineWidth = 1.5;
            context.strokeStyle = "#fff";
            context.stroke();
          }
        }
      }
    }
  }, [
    active,
    effectiveZoom,
    fullTimeRange,
    hover,
    plottedCurves,
    probeRef,
    series,
    unit,
  ]);

  return (
    <canvas
      ref={canvasRef}
      className="live-canvas"
      role="img"
      aria-label="Live recording chart"
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
      onClick={(event) => {
        event.stopPropagation();
        onPin();
      }}
    />
  );
}
type ChartCursorProps = {
  points?: Array<{ x: number; y: number }>;
  left?: number;
  width?: number;
  pointerYRef?: { current: number | undefined };
  series?: ChartSeries[];
  active?: Metric[];
  unit?: LoadUnit;
};
function ActiveSampleDot({
  x,
  yAxisId,
  value,
  color,
}: {
  x: number;
  yAxisId: Metric;
  value: number | undefined;
  color: string;
}) {
  const yScale = useYAxisScale(yAxisId);
  if (value === undefined || !yScale) return null;
  const y = yScale(value);
  if (y === undefined) return null;
  return (
    <circle
      cx={x}
      cy={y}
      r={3}
      fill={color}
      stroke="#fff"
      strokeWidth={1.5}
      pointerEvents="none"
    />
  );
}
function ChartCursor({
  points,
  left,
  width,
  pointerYRef,
  series = [],
  active = [],
  unit = "g",
}: ChartCursorProps) {
  const pointerY = pointerYRef?.current;
  const activeLabel = useActiveTooltipLabel();
  const xScale = useXAxisScale();
  const activeSeconds = Number(activeLabel);
  const activeX =
    Number.isFinite(activeSeconds) && xScale
      ? xScale(activeSeconds)
      : undefined;
  if (!points?.length || left === undefined || width === undefined) return null;
  const start = points[0];
  const end = points[points.length - 1];
  const timeMs = activeSeconds * 1000;
  return (
    <g className="chart-crosshair" aria-hidden="true">
      <line
        x1={start.x}
        y1={start.y}
        x2={end.x}
        y2={end.y}
        stroke="var(--muted)"
        strokeWidth={1}
        strokeDasharray="3 3"
        pointerEvents="none"
      />
      {pointerY !== undefined && (
        <line
          x1={left}
          y1={pointerY}
          x2={left + width}
          y2={pointerY}
          stroke="var(--muted)"
          strokeWidth={1}
          strokeDasharray="3 3"
          pointerEvents="none"
        />
      )}
      {activeX !== undefined &&
        series.flatMap((s) =>
          active.flatMap((key) => {
            if (isMotorMetric(key)) {
              return (s.motors ?? []).flatMap((motor) => {
                const value = interpolatedValue(s, timeMs, key, motor, unit);
                return value === undefined
                  ? []
                  : [
                      <ActiveSampleDot
                        key={`${s.id}-${key}-${motor}`}
                        x={activeX}
                        yAxisId={key}
                        value={value}
                        color={metrics[key].color}
                      />,
                    ];
              });
            }
            const value = interpolatedValue(s, timeMs, key, undefined, unit);
            return value === undefined
              ? []
              : [
                  <ActiveSampleDot
                    key={`${s.id}-${key}`}
                    x={activeX}
                    yAxisId={key}
                    value={value}
                    color={metrics[key].color}
                  />,
                ];
          }),
        )}
    </g>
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
      values: series.map((s) =>
        interpolatedValue(s, timeMs, row.metric, row.motor, unit),
      ),
    }))
    .filter((row) => row.values.some((value) => value !== undefined));
  if (!rows.length) return null;
  return (
    <div className="chart-tooltip">
      <div className="tooltip-time">{seconds.toFixed(2)} s</div>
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
type FreePointerSample = {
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
          {motorLabel} · {pointer.seconds.toFixed(2)} s
        </span>
      </div>
    </>
  );
}
export function MeasurementsChart({
  series,
  selected,
  unit,
  live = false,
  smooth = false,
  zoom,
  onZoomChange,
  resetKey,
}: {
  series: ChartSeries[];
  selected: Metric[];
  unit: LoadUnit;
  live?: boolean;
  smooth?: boolean;
  zoom?: TimeRange;
  onZoomChange?: (range: TimeRange | undefined) => void;
  resetKey?: string;
}) {
  const pointerYRef = useRef<number | undefined>(undefined);
  const chartRef = useRef<HTMLDivElement>(null);
  const scaleProbeRef = useRef<PlotScaleProbeState>({ yScales: {} });
  const pinnedRef = useRef(false);
  const [pinned, setPinned] = useState(false);
  const [freePointer, setFreePointer] = useState<FreePointerSample>();
  const [canvasHover, setCanvasHover] = useState<CanvasHover>();
  const seriesKey = `${series.map((item) => item.id).join("\u0000")}\u0000${resetKey ?? ""}`;
  const renderedSeries = useMemo(
    () =>
      series.map((item) => {
        const samples = smooth
          ? smoothChartSamples(item.samples)
          : item.samples;
        return {
          ...item,
          samples,
          _efficiency: selected.includes("efficiency")
            ? efficiencySeries(samples)
            : undefined,
        };
      }),
    [series, smooth, selected],
  );
  const active = useMemo(
    () =>
      metricOrder.filter(
        (key) =>
          selected.includes(key) &&
          (!isMotorMetric(key) || renderedSeries.some((s) => s.motors?.length)),
      ),
    [renderedSeries, selected],
  );
  const motorMetrics = active.filter(isMotorMetric);
  const motorNumbers = useMemo(
    () =>
      Array.from(new Set(renderedSeries.flatMap((s) => s.motors ?? []))).sort(
        (a, b) => a - b,
      ),
    [renderedSeries],
  );
  const numberedMotors = motorNumbers.length > 1;
  const plottedCurves = useMemo<PlottedCurve[]>(() => {
    const curves: PlottedCurve[] = [];
    renderedSeries.forEach((item, seriesIndex) => {
      // The live canvas draws every sample. Bound the extra hover hit-test
      // work while recording, then expose every point in a full MQTB run.
      const stride = Math.max(
        1,
        Math.ceil(item.samples.length / (live ? 1000 : 5000)),
      );
      const indexes = item.samples.flatMap((_, sampleIndex) =>
        sampleIndex % stride && sampleIndex !== item.samples.length - 1
          ? []
          : [sampleIndex],
      );
      for (const metric of active) {
        if (isMotorMetric(metric)) {
          (item.motors ?? []).forEach((motor) => {
            const points: PlottedPoint[] = indexes.flatMap((sampleIndex) => {
              const sample = item.samples[sampleIndex];
              const value = measurementValue(sample, metric, motor, unit);
              return typeof value === "number" && Number.isFinite(value)
                ? [
                    {
                      seconds: metricTimeMs(sample, metric) / 1000,
                      value,
                      seriesIndex,
                      sampleIndex,
                      metric,
                      motor,
                    },
                  ]
                : [];
            });
            if (points.length)
              curves.push({
                key: `${item.id}-${metric}-${motor}`,
                metric,
                seriesIndex,
                motor,
                points,
              });
          });
          continue;
        }
        const points: PlottedPoint[] = indexes.flatMap((sampleIndex) => {
          const sample = item.samples[sampleIndex];
          const value =
            metric === "efficiency"
              ? item._efficiency?.[sampleIndex]
              : measurementValue(sample, metric, undefined, unit);
          return typeof value === "number" && Number.isFinite(value)
            ? [
                {
                  seconds: metricTimeMs(sample, metric) / 1000,
                  value,
                  seriesIndex,
                  sampleIndex,
                  metric,
                },
              ]
            : [];
        });
        if (points.length)
          curves.push({
            key: `${item.id}-${metric}`,
            metric,
            seriesIndex,
            points,
          });
      }
    });
    return curves;
  }, [active, renderedSeries, unit, live]);
  const fullTimeRange = chartTimeRange(renderedSeries, active);
  const effectiveZoom =
    zoom && fullTimeRange ? clampTimeRange(zoom, fullTimeRange) : undefined;
  const xDomain = effectiveZoom ?? ["dataMin", "dataMax"];
  const visibleSpan = effectiveZoom
    ? effectiveZoom[1] - effectiveZoom[0]
    : undefined;
  const latestSampleTime = renderedSeries.reduce(
    (max, item) => Math.max(max, item.samples.at(-1)?.t ?? 0),
    0,
  );
  const tickDigits =
    visibleSpan !== undefined
      ? visibleSpan < 1
        ? 3
        : visibleSpan < 10
          ? 2
          : 1
      : latestSampleTime < 1000
        ? 3
        : 1;
  const units = active.reduce<
    Array<{ kind: "metric"; key: Metric } | { kind: "motors" }>
  >((result, key) => {
    if (isMotorMetric(key)) {
      if (!result.some((unit) => unit.kind === "motors"))
        result.push({ kind: "motors" });
    } else result.push({ kind: "metric", key });
    return result;
  }, []);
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
    const next: FreePointerSample = {
      key: `${nearest.curve.key}:${nearest.point.sampleIndex}`,
      x: surfaceRect.left - chartRect.left + nearest.x,
      y: surfaceRect.top - chartRect.top + nearest.y,
      seriesIndex: nearest.curve.seriesIndex,
      metric: nearest.curve.metric,
      motor: nearest.curve.motor,
      value: nearest.point.value,
      seconds: nearest.point.seconds,
      placeLeft: rightRoom < 146 && leftRoom > rightRoom,
      placeBelow: nearest.y - area.y < 60,
    };
    setFreePointer((current) =>
      current?.key === next.key &&
      current.x === next.x &&
      current.y === next.y &&
      current.placeLeft === next.placeLeft &&
      current.placeBelow === next.placeBelow
        ? current
        : next,
    );
  };
  const trackPointer = (state: MouseHandlerDataParam) => {
    if (pinnedRef.current) return;
    const y = state.isTooltipActive ? state.activeCoordinate?.y : undefined;
    pointerYRef.current =
      typeof y === "number" && Number.isFinite(y) ? y : undefined;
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
  const pinSample = (
    state: MouseHandlerDataParam,
    event?: { stopPropagation: () => void },
  ) => {
    if (pinnedRef.current || !state.isTooltipActive) return;
    const y = state.activeCoordinate?.y;
    if (
      state.activeLabel == null ||
      !Number.isFinite(Number(state.activeLabel)) ||
      typeof y !== "number" ||
      !Number.isFinite(y)
    )
      return;
    event?.stopPropagation();
    pointerYRef.current = y;
    pinnedRef.current = true;
    setFreePointer(undefined);
    setPinned(true);
  };
  function pinCanvasSample() {
    if (pinnedRef.current || !canvasHover) return;
    pointerYRef.current = canvasHover.pointerY;
    pinnedRef.current = true;
    setFreePointer(undefined);
    setPinned(true);
  }
  function clearChartHover() {
    chartRef.current?.querySelector(".recharts-wrapper")?.dispatchEvent(
      new MouseEvent("mouseout", {
        bubbles: true,
        relatedTarget: document.body,
      }),
    );
  }
  const releasePin = () => {
    if (!pinnedRef.current) return;
    clearChartHover();
    pinnedRef.current = false;
    pointerYRef.current = undefined;
    setFreePointer(undefined);
    setCanvasHover(undefined);
    setPinned(false);
  };
  useEffect(() => {
    clearChartHover();
    pinnedRef.current = false;
    pointerYRef.current = undefined;
    setFreePointer(undefined);
    setCanvasHover(undefined);
    setPinned(false);
  }, [zoom, seriesKey, live]);
  const activeKey = active.join("\u0000");
  useEffect(() => {
    setFreePointer(undefined);
  }, [activeKey, seriesKey, smooth, unit]);
  const hasSamples = renderedSeries.some((s) => s.samples.length);
  const isCanvas = live && hasSamples;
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
          unit={unit}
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
      ) : hasSamples ? (
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            margin={{ top: 12, right: 8, bottom: 4, left: 8 }}
            onMouseMove={trackPointer}
            onMouseLeave={() => {
              if (!pinnedRef.current) pointerYRef.current = undefined;
            }}
            onClick={pinSample}
          >
            <HorizontalZoom
              containerRef={chartRef}
              fullRange={fullTimeRange}
              range={effectiveZoom}
              onChange={onZoomChange}
              onInteract={releasePin}
            />
            <PlotScaleProbe
              probeRef={scaleProbeRef}
              active={active}
              chartRef={chartRef}
            />
            <CartesianGrid
              stroke="var(--border)"
              strokeDasharray="3 4"
              vertical={false}
            />
            <XAxis
              type="number"
              dataKey="seconds"
              domain={xDomain}
              allowDataOverflow={!!effectiveZoom}
              stroke="var(--muted)"
              tickFormatter={(v) => `${Number(v).toFixed(tickDigits)}s`}
            />
            {active.map((key, i) => (
              <YAxis
                key={key}
                yAxisId={key}
                orientation={i % 2 ? "right" : "left"}
                stroke={metrics[key].color}
                width={active.length > 4 ? 32 : 46}
                tickCount={5}
                domain={key === "throttle" ? [0, 100] : ["auto", "auto"]}
                label={{
                  value: metricUnit(key, unit),
                  position: "insideTop",
                  fill: metrics[key].color,
                }}
                tickFormatter={(v) =>
                  Number(v).toLocaleString(undefined, {
                    maximumFractionDigits: key === "rpm" ? 2 : 1,
                  })
                }
              />
            ))}
            <Tooltip
              content={
                <ChartTooltip
                  series={renderedSeries}
                  activeMetrics={active}
                  unit={unit}
                />
              }
              cursor={
                <ChartCursor
                  pointerYRef={pointerYRef}
                  series={renderedSeries}
                  active={active}
                  unit={unit}
                />
              }
              wrapperStyle={{ zIndex: 5, pointerEvents: "none" }}
              isAnimationActive={false}
              active={pinned ? true : undefined}
            />
            {renderedSeries.flatMap((s, index) => {
              const stride = Math.max(1, Math.ceil(s.samples.length / 5000));
              const points = s.samples.flatMap((q, sampleIndex) =>
                sampleIndex % stride && sampleIndex !== s.samples.length - 1
                  ? []
                  : [
                      {
                        ...q,
                        seconds: q.t / 1000,
                        thrustG:
                          q.thrustG === undefined
                            ? undefined
                            : q.thrustG * loadUnits[unit].factor,
                        efficiency: s._efficiency?.[sampleIndex],
                      },
                    ],
              );
              const linePoints = (key: Metric) =>
                points.map((point) => ({
                  ...point,
                  seconds: metricTimeMs(point, key) / 1000,
                }));
              const strokeDasharray = chartPattern(index).dash;
              return units.flatMap((axis) => {
                if (axis.kind === "metric") {
                  const key = axis.key;
                  return [
                    <Line
                      key={`${s.id}-${key}`}
                      name={`${seriesLabel(s)} · ${metrics[key].label} (${metricUnit(key, unit)})`}
                      data={linePoints(key)}
                      dataKey={key}
                      type={key === "throttle" ? "stepAfter" : "linear"}
                      yAxisId={key}
                      stroke={metrics[key].color}
                      strokeDasharray={strokeDasharray}
                      dot={false}
                      activeDot={false}
                      strokeWidth={1.8}
                      isAnimationActive={false}
                      connectNulls={false}
                    />,
                  ];
                }
                return (s.motors ?? []).flatMap((motor) =>
                  motorMetrics.map((key) => {
                    const label = `${metrics[key].label}${
                      s.motors!.length > 1 ? ` ${motor + 1}` : ""
                    }`;
                    return (
                      <Line
                        key={`${s.id}-${key}-${motor}`}
                        name={`${seriesLabel(s)} · ${label} (${metricUnit(key, unit)})`}
                        data={linePoints(key).map((q) => ({
                          ...q,
                          value: measurementValue(q, key, motor, unit),
                        }))}
                        dataKey="value"
                        yAxisId={key}
                        stroke={metrics[key].color}
                        strokeDasharray={strokeDasharray}
                        dot={false}
                        activeDot={false}
                        strokeWidth={1.8}
                        isAnimationActive={false}
                        connectNulls={false}
                      />
                    );
                  }),
                );
              });
            })}
          </LineChart>
        </ResponsiveContainer>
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
}
