import { useEffect, useRef } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  useActiveTooltipLabel,
  useXAxisScale,
  useYAxisScale,
} from "recharts";
import type { MouseHandlerDataParam } from "recharts";
import type { Sample } from "./types";
import { loadUnits, type LoadUnit } from "./calibration";
export const metrics = {
  throttle: { label: "Throttle", unit: "%", color: "#ffbb00" },
  voltage: { label: "Voltage", unit: "V", color: "#ff5757" },
  current: { label: "Current", unit: "A", color: "#3b82f6" },
  power: { label: "Power", unit: "W", color: "#a855f7" },
  thrustG: { label: "Thrust", unit: "g", color: "#35c581" },
  efficiency: { label: "Efficiency", unit: "g/W", color: "#14b8a6" },
  rpm: { label: "RPM", unit: "rpm", color: "#84cc16" },
  escTemp: { label: "ESC temp", unit: "°C", color: "#f97316" },
} as const;
export type Metric = keyof typeof metrics;
export const metricOrder = Object.keys(metrics) as Metric[];
export const isMotorMetric = (key: Metric) =>
  key === "escTemp" || key === "rpm";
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
}: {
  selected: Metric[];
  onChange: (m: Metric[]) => void;
  unit: LoadUnit;
  showMotorTelemetry?: boolean;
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
  const raw = samples.map(chartEfficiency);
  const times = samples.map((sample) => metricTimeMs(sample, "efficiency"));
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
  return samples.map((_, index) => {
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
  else if (key === "rpm") value = sample.rpm?.[motor ?? -1];
  else value = sample.escTemperature?.[motor ?? -1];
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
  const digits =
    key === "throttle" ? 1 : key === "rpm" || key === "escTemp" ? 0 : 2;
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
function CanvasChart({
  series,
  selected,
  unit,
}: {
  series: ChartSeries[];
  selected: Metric[];
  unit: LoadUnit;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const active = metricOrder.filter(
    (key) =>
      selected.includes(key) &&
      (!isMotorMetric(key) || series.some((s) => s.motors?.length)),
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    const dpr = Math.max(1, window.devicePixelRatio || 1);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, rect.width, rect.height);

    const style = getComputedStyle(canvas);
    const fontFamily = style.fontFamily || "sans-serif";
    const border = style.getPropertyValue("--border").trim() || "#333";
    const muted = style.getPropertyValue("--muted").trim() || "#888";
    const pad = { left: 12, right: 12, top: 10, bottom: 22 };
    const plotWidth = rect.width - pad.left - pad.right;
    const plotHeight = rect.height - pad.top - pad.bottom;
    if (plotWidth <= 0 || plotHeight <= 0) return;

    let timeMin = Infinity;
    let timeMax = -Infinity;
    for (const item of series)
      for (const key of active)
        for (const sample of item.samples) {
          const time = metricTimeMs(sample, key);
          if (!Number.isFinite(time)) continue;
          timeMin = Math.min(timeMin, time);
          timeMax = Math.max(timeMax, time);
        }
    if (!Number.isFinite(timeMin) || !Number.isFinite(timeMax)) return;
    if (timeMax <= timeMin) timeMax = timeMin + 1;

    const x = (time: number) =>
      pad.left + ((time - timeMin) / (timeMax - timeMin)) * plotWidth;
    const y = (value: number, min: number, max: number) =>
      pad.top + plotHeight - ((value - min) / (max - min || 1)) * plotHeight;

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
    for (let i = 0; i <= 4; i++) {
      const time = timeMin + ((timeMax - timeMin) * i) / 4;
      context.fillText(
        `${(time / 1000).toFixed(1)}s`,
        pad.left + (plotWidth * i) / 4,
        rect.height - 4,
      );
    }

    const drawSeries = (
      points: Array<{ time: number; value: number | undefined }>,
      color: string,
    ) => {
      const values = points
        .map((point) => point.value)
        .filter((value): value is number => value !== undefined);
      if (values.length < 2) return;
      let min = Math.min(...values);
      let max = Math.max(...values);
      const span = max - min;
      if (span <= 0) {
        min -= 1;
        max += 1;
      } else {
        min -= span * 0.05;
        max += span * 0.05;
      }
      context.strokeStyle = color;
      context.lineWidth = 1.8;
      context.lineJoin = "round";
      context.lineCap = "round";
      context.beginPath();
      let drawing = false;
      for (const point of points) {
        if (point.value === undefined) {
          drawing = false;
          continue;
        }
        const px = x(point.time);
        const py = y(point.value, min, max);
        if (drawing) context.lineTo(px, py);
        else context.moveTo(px, py);
        drawing = true;
      }
      context.stroke();
    };

    for (const item of series) {
      for (const key of active.filter((metric) => !isMotorMetric(metric))) {
        drawSeries(
          item.samples.map((sample, index) => ({
            time: metricTimeMs(sample, key),
            value:
              key === "efficiency" && item._efficiency
                ? item._efficiency[index]
                : measurementValue(sample, key, undefined, unit),
          })),
          metrics[key].color,
        );
      }
      const motorKeys = active.filter(isMotorMetric);
      for (const motor of item.motors ?? [])
        for (const key of motorKeys) {
          drawSeries(
            item.samples.map((sample) => ({
              time: metricTimeMs(sample, key),
              value: measurementValue(sample, key, motor, unit),
            })),
            metrics[key].color,
          );
        }
    }
  }, [active, series, unit]);

  return (
    <canvas
      ref={canvasRef}
      className="live-canvas"
      role="img"
      aria-label="Live recording chart"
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
export function MeasurementsChart({
  series,
  selected,
  unit,
  live = false,
}: {
  series: ChartSeries[];
  selected: Metric[];
  unit: LoadUnit;
  live?: boolean;
}) {
  const pointerYRef = useRef<number | undefined>(undefined);
  const renderedSeries = series.map((item) => ({
    ...item,
    _efficiency: efficiencySeries(item.samples),
  }));
  const active = metricOrder.filter(
    (key) =>
      selected.includes(key) &&
      (!isMotorMetric(key) || renderedSeries.some((s) => s.motors?.length)),
  );
  const motorMetrics = active.filter(isMotorMetric);
  const units = active.reduce<
    Array<{ kind: "metric"; key: Metric } | { kind: "motors" }>
  >((result, key) => {
    if (isMotorMetric(key)) {
      if (!result.some((unit) => unit.kind === "motors"))
        result.push({ kind: "motors" });
    } else result.push({ kind: "metric", key });
    return result;
  }, []);
  const trackPointer = (state: MouseHandlerDataParam) => {
    const y = state.isTooltipActive ? state.activeCoordinate?.y : undefined;
    pointerYRef.current =
      typeof y === "number" && Number.isFinite(y) ? y : undefined;
  };
  return (
    <div className="chart">
      {live && renderedSeries.some((s) => s.samples.length) ? (
        <CanvasChart series={renderedSeries} selected={selected} unit={unit} />
      ) : renderedSeries.some((s) => s.samples.length) ? (
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            margin={{ top: 12, right: 8, bottom: 4, left: 8 }}
            onMouseMove={trackPointer}
            onMouseLeave={() => {
              pointerYRef.current = undefined;
            }}
          >
            <CartesianGrid
              stroke="var(--border)"
              strokeDasharray="3 4"
              vertical={false}
            />
            <XAxis
              type="number"
              dataKey="seconds"
              domain={["dataMin", "dataMax"]}
              stroke="var(--muted)"
              tickFormatter={(v) => `${Number(v).toFixed(1)}s`}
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
                    maximumFractionDigits: 1,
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
            />
            {renderedSeries.flatMap((s, index) => {
              const stride = Math.max(1, Math.ceil(s.samples.length / 1000));
              const points = s.samples.flatMap((q, sampleIndex) =>
                sampleIndex % stride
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
                          value:
                            key === "escTemp"
                              ? q.escTemperature?.[motor]
                              : q.rpm?.[motor],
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
    </div>
  );
}
