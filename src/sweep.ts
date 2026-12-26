import type { Run, Sample } from "./types";
import type { LoadUnit } from "./calibration";
import {
  efficiencySeries,
  measurementValue,
  type Metric,
} from "./MeasurementsChart";

export function startVoltage(run: Run) {
  return run.samples.find((s) => Number.isFinite(s.voltage) && s.voltage! > 0)
    ?.voltage;
}

export function lostBattery(s: Sample) {
  return s.cellCount === 0 || s.batteryState === 3 || s.batteryState === 4;
}

function signature(run: Run) {
  return JSON.stringify([
    run.profile.points.map((p) => [p.timeMs, p.throttle, !!p.minimum]),
    [...run.selected].sort(),
    !!run.identity.simulated,
  ]);
}

export function prepareSweep(runs: Run[]) {
  if (runs.length < 2) throw Error("Select at least two runs.");
  const profile = signature(runs[0]);
  const rows = runs
    .map((run) => {
      if (run.state !== "complete" || signature(run) !== profile)
        throw Error(
          "Select completed runs with the same throttle profile, motor selection and simulator mode.",
        );
      const voltage = startVoltage(run);
      if (voltage === undefined)
        throw Error("Each run needs a positive starting voltage.");
      return { run, voltage };
    })
    .sort((a, b) => a.voltage - b.voltage);
  for (let i = 1; i < rows.length; i++) {
    if (rows[i].voltage === rows[i - 1].voltage)
      throw Error(
        "Select only one run at " + rows[i].voltage.toFixed(2) + " V.",
      );
  }
  return rows;
}
export type Sweep = ReturnType<typeof prepareSweep>;

// Use the profile clock, so the same throttle step lines up across runs.
// Interpolate between adjacent valid samples only. Preserve missing cells.
export function surface(
  rows: Sweep,
  metric: Metric,
  unit: LoadUnit,
  motor: number,
) {
  const times = [
    ...new Set(rows.flatMap(({ run }) => run.samples.map((s) => s.t))),
  ].sort((a, b) => a - b);
  const electrical = ["current", "power", "efficiency"].includes(metric);
  const z = rows.map(({ run }) => {
    const samples = run.samples;
    const efficiency =
      metric === "efficiency"
        ? efficiencySeries(
            samples.map((s) =>
              lostBattery(s) ? { ...s, power: undefined } : s,
            ),
          )
        : undefined;
    const values = samples.map((s, i) =>
      electrical && lostBattery(s)
        ? undefined
        : efficiency
          ? efficiency[i]
          : measurementValue(s, metric, motor, unit),
    );
    let i = 0;
    return times.map((t) => {
      while (i < samples.length && samples[i].t < t) i++;
      if (samples[i]?.t === t) return values[i] ?? null;
      const a = values[i - 1],
        b = values[i];
      if (a === undefined || b === undefined) return null;
      return (
        a +
        ((b - a) * (t - samples[i - 1].t)) / (samples[i].t - samples[i - 1].t)
      );
    });
  });
  return { x: times.map((t) => t / 1000), y: rows.map((r) => r.voltage), z };
}

export type SurfaceGrid = ReturnType<typeof surface>;

export function hasSurface(grid: SurfaceGrid) {
  return grid.z.some(
    (row, i) =>
      i > 0 &&
      row.some(
        (v, j) =>
          j > 0 &&
          v !== null &&
          row[j - 1] !== null &&
          grid.z[i - 1][j] !== null &&
          grid.z[i - 1][j - 1] !== null,
      ),
  );
}

export function surfacePeak(grid: SurfaceGrid) {
  let peak = 0;
  for (const row of grid.z)
    for (const v of row) if (v !== null) peak = Math.max(peak, Math.abs(v));
  return peak;
}
export function relativeSurface(grid: SurfaceGrid, peak = surfacePeak(grid)) {
  return {
    ...grid,
    z: grid.z.map((row) =>
      row.map((v) => (v === null ? null : peak ? (100 * v) / peak : 0)),
    ),
  };
}

// Keep every measured row, but space cross wires so the net stays legible.
// Null separators prevent Plotly from joining unrelated lines or sensor gaps.
export function wireGrid(grid: SurfaceGrid) {
  const x: (number | null)[] = [],
    y: (number | null)[] = [],
    z: (number | null)[] = [];
  function point(i: number, j: number) {
    x.push(grid.x[j]);
    y.push(grid.y[i]);
    z.push(grid.z[i][j]);
  }
  function end() {
    x.push(null);
    y.push(null);
    z.push(null);
  }
  grid.y.forEach((_, i) => {
    grid.x.forEach((_, j) => point(i, j));
    end();
  });
  const stride = Math.max(1, Math.ceil(grid.x.length / 48));
  grid.x.forEach((_, j) => {
    if (j % stride !== 0 && j !== grid.x.length - 1) return;
    grid.y.forEach((_, i) => point(i, j));
    end();
  });
  return { x, y, z };
}

// Only transfer profile and measurement channels. A run can also contain
// device identifiers, notes, calibration and raw controller data.
const chartChannels = [
  "t",
  "throttle",
  "commandTimeMs",
  "latencyMs",
  "batteryTimeMs",
  "motorTelemetryTimeMs",
  "hxTimeMs",
  "voltage",
  "current",
  "power",
  "rpm",
  "escTemperature",
  "thrustG",
  "escTelemetryInvalidPct",
  "escTelemetryRejected",
  "cellCount",
  "batteryState",
] as const satisfies readonly (keyof Sample)[];
export function chartExport(name: string, runs: Run[]) {
  return {
    kind: "vbat-3d-v1",
    name,
    layers: runs.map(({ timing, profile, selected, samples, identity }) => ({
      timing,
      profile: {
        points: profile.points.map(({ timeMs, throttle, minimum }) => ({
          timeMs,
          throttle,
          minimum,
        })),
      },
      selected,
      simulated: identity.simulated,
      samples: samples.map((s) =>
        Object.fromEntries(chartChannels.map((k) => [k, s[k]])),
      ),
    })),
  };
}
