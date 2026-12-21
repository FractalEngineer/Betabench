import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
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
};
const seriesLabel = (series: ChartSeries) =>
  series.notes?.trim() || series.name;
const metricUnit = (key: Metric, unit: LoadUnit) =>
  key === "thrustG" ? unit : metrics[key].unit;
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
  else if (key === "efficiency")
    value =
      sample.thrustG !== undefined &&
      sample.power !== undefined &&
      sample.power > 0
        ? sample.thrustG / sample.power
        : undefined;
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
  samples: Sample[],
  timeMs: number,
  key: Metric,
  motor: number | undefined,
  unit: LoadUnit,
) {
  if (!samples.length) return undefined;
  const timeAt = (index: number) => metricTimeMs(samples[index], key);
  if (timeMs <= timeAt(0))
    return measurementValue(samples[0], key, motor, unit);
  if (timeMs >= timeAt(samples.length - 1))
    return measurementValue(samples.at(-1), key, motor, unit);
  let low = 0;
  let high = samples.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (timeAt(middle) < timeMs) low = middle + 1;
    else high = middle;
  }
  const after = samples[low];
  const before = samples[low - 1];
  const start = measurementValue(before, key, motor, unit);
  const end = measurementValue(after, key, motor, unit);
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
        interpolatedValue(s.samples, timeMs, row.metric, row.motor, unit),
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
                  {metrics[metric].label}
                  {motorLabel} ({metricUnit(metric, unit)})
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
}: {
  series: ChartSeries[];
  selected: Metric[];
  unit: LoadUnit;
}) {
  const active = metricOrder.filter(
    (key) =>
      selected.includes(key) &&
      (!isMotorMetric(key) || series.some((s) => s.motors?.length)),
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
  return (
    <div className="chart">
      {series.some((s) => s.samples.length) ? (
        <ResponsiveContainer width="100%" height="100%">
          <LineChart margin={{ top: 12, right: 8, bottom: 4, left: 8 }}>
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
                  series={series}
                  activeMetrics={active}
                  unit={unit}
                />
              }
              cursor={{ stroke: "var(--muted)", strokeDasharray: "3 3" }}
              wrapperStyle={{ zIndex: 5, pointerEvents: "none" }}
              isAnimationActive={false}
            />
            {series.flatMap((s, index) => {
              const points = s.samples
                .filter(
                  (_, i, a) =>
                    i % Math.max(1, Math.ceil(a.length / 1000)) === 0,
                )
                .map((q) => ({
                  ...q,
                  seconds: q.t / 1000,
                  thrustG:
                    q.thrustG === undefined
                      ? undefined
                      : q.thrustG * loadUnits[unit].factor,
                  efficiency:
                    q.thrustG !== undefined &&
                    q.power !== undefined &&
                    q.power > 0
                      ? q.thrustG / q.power
                      : undefined,
                }));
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
