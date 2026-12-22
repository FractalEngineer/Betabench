import type { Run, Sample } from "./types";

export type RunSummary = {
  basis: "held" | "peak";
  thrustG?: number;
  current?: number;
  power?: number;
  efficiency?: number;
};

const SAMPLE_HALF_WINDOW_MS = 100;
const THROTTLE_EPSILON = 1e-6;

function average(values: (number | undefined)[]) {
  const finite = values.filter(
    (value): value is number => value !== undefined && Number.isFinite(value),
  );
  return finite.length
    ? finite.reduce((sum, value) => sum + value, 0) / finite.length
    : undefined;
}

function summarizeSamples(samples: Sample[]) {
  const thrustG = average(samples.map((sample) => sample.thrustG));
  const current = average(samples.map((sample) => sample.current));
  const power = average(samples.map((sample) => sample.power));
  return {
    thrustG,
    current,
    power,
    efficiency:
      thrustG !== undefined && power !== undefined && power > 0
        ? thrustG / power
        : undefined,
  };
}

function lastFullThrottleWindow(run: Run) {
  let maxThrottle = 0;
  for (const point of run.profile.points)
    if (Number.isFinite(point.throttle) && point.throttle > maxThrottle)
      maxThrottle = point.throttle;
  if (maxThrottle <= 0) return undefined;

  let center: number | undefined;
  for (let i = 1; i < run.profile.points.length; i++) {
    const start = run.profile.points[i - 1];
    const end = run.profile.points[i];
    if (
      end.timeMs > start.timeMs &&
      Math.abs(start.throttle - maxThrottle) <= THROTTLE_EPSILON &&
      Math.abs(end.throttle - maxThrottle) <= THROTTLE_EPSILON
    )
      center = (start.timeMs + end.timeMs) / 2;
  }
  return center === undefined ? undefined : { center, maxThrottle };
}

export function summarizeRun(run: Run): RunSummary {
  let peak: Sample | undefined;
  for (const sample of run.samples)
    if (
      sample.thrustG !== undefined &&
      Number.isFinite(sample.thrustG) &&
      (peak === undefined || sample.thrustG > peak.thrustG!)
    )
      peak = sample;
  if (!peak) return { basis: "peak" };

  const peakSummary: RunSummary = {
    basis: "peak",
    thrustG: peak.thrustG,
    current: peak.current,
    power: peak.power,
    efficiency:
      peak.thrustG !== undefined && peak.power !== undefined && peak.power > 0
        ? peak.thrustG / peak.power
        : undefined,
  };

  const hold = lastFullThrottleWindow(run);
  if (hold !== undefined) {
    const window = run.samples.filter(
      (sample) =>
        Math.abs(sample.t - hold.center) <= SAMPLE_HALF_WINDOW_MS &&
        Math.abs(sample.throttle - hold.maxThrottle) <= THROTTLE_EPSILON,
    );
    const held = summarizeSamples(window);
    if (held.thrustG !== undefined) return { basis: "held", ...held };
  }
  return peakSummary;
}
