import type { Sample } from "./types";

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

