import { duration } from "./profiles";
import type { Profile, Run, Sample } from "./types";

export const DEFAULT_LOG_HZ = 25;
export const MIN_LOG_HZ = 5;
export const MAX_LOG_HZ = 50;
export const DEV_MAX_LOG_HZ = 100;
// Four slots cover USB reply bursts up to ~35 ms at 100 Hz.
export const MAX_TELEMETRY_BATCHES = 4;
export const RECORDING_ESC_HZ = 50;
export const LOG_STEP_HZ = 5;

// Use the displayed precision. A 24.998 Hz capture reads as 25.0 Hz.
// Missing a slot also matters when an extra boundary hides the loss.
export function missedLogRate(run: Run) {
  if (!run.sampleRateHz || run.state !== "complete") return false;
  return (
    (run.achievedSampleRateHz !== undefined &&
      Number(run.achievedSampleRateHz.toFixed(1)) < run.sampleRateHz) ||
    run.samples.length < expectedSampleCount(run.profile, run.sampleRateHz)
  );
}

// `t` is the scheduled logical slot. The measurement finishes `latencyMs`
// later on the same run clock, or `acquiredTimeMs` when recorded explicitly.
// Older files only carry `t` and `latencyMs`.
export function sampleAcquiredMs(sample: Sample) {
  return sample.acquiredTimeMs ?? sample.t + (sample.latencyMs ?? 0);
}

export function achievedSampleRateHz(samples: Sample[]) {
  if (samples.length < 2) return undefined;
  const span =
    sampleAcquiredMs(samples[samples.length - 1]) -
    sampleAcquiredMs(samples[0]);
  if (!(span > 0)) return undefined;
  const rate = ((samples.length - 1) * 1000) / span;
  return Number.isFinite(rate) ? rate : undefined;
}

export function expectedSampleCount(profile: Profile, sampleRateHz: number) {
  if (!(sampleRateHz > 0)) return 0;
  const end = duration(profile);
  if (!(end > 0)) return 0;
  const interval = 1000 / sampleRateHz;
  const gridCount = Math.ceil((end * sampleRateHz) / 1000 - 1e-9);
  const boundaries = [...new Set(profile.points.map((point) => point.timeMs))]
    .filter((timeMs) => timeMs < end)
    .filter((timeMs) => {
      const ratio = timeMs / interval;
      return Math.abs(ratio - Math.round(ratio)) > 1e-6;
    });
  return gridCount + boundaries.length;
}
