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
  voltage: { label: "Voltage", unit: "V", color: "#ff5757" },
  throttle: { label: "Throttle", unit: "%", color: "#ffbb00" },
  current: { label: "Current", unit: "A", color: "#3b82f6" },
  power: { label: "Power", unit: "W", color: "#a855f7" },
  efficiency: { label: "Efficiency", unit: "g/W", color: "#14b8a6" },
  rpm: { label: "RPM", unit: "rpm", color: "#84cc16" },
  escTemp: { label: "ESC temp", unit: "°C", color: "#f97316" },
  thrustG: { label: "Thrust", unit: "g", color: "#35c581" },
} as const;
export type Metric = keyof typeof metrics;
export const metricOrder = Object.keys(metrics) as Metric[];
export const isMotorMetric = (key: Metric) =>
  key === "escTemp" || key === "rpm";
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
type ChartSeries = {
  id: string;
  name: string;
  samples: Sample[];
  motors?: number[];
};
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
  const metricUnit = (key: Metric) =>
    key === "thrustG" ? unit : metrics[key].unit;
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
                  value: key === "thrustG" ? unit : metrics[key].unit,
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
              contentStyle={{
                background: "var(--surface)",
                border: "1px solid var(--border)",
                color: "var(--text)",
              }}
              labelFormatter={(v) => `${Number(v).toFixed(2)} s`}
              formatter={(v, name) => [
                typeof v === "number" ? v.toFixed(2) : v,
                name,
              ]}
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
              return units.flatMap((unit) => {
                const strokeDasharray =
                  index % 3 === 1 ? "7 4" : index % 3 === 2 ? "2 3" : undefined;
                if (unit.kind === "metric") {
                  const key = unit.key;
                  return [
                    <Line
                      key={`${s.id}-${key}`}
                      name={`${s.name} · ${metrics[key].label} (${metricUnit(key)})`}
                      data={points}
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
                        name={`${s.name} · ${label} (${metricUnit(key)})`}
                        data={points.map((q) => ({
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
