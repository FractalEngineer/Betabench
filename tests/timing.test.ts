import { describe, expect, it } from "vitest";
import { achievedSampleRateHz, sampleAcquiredMs } from "../src/timing";
import type { Sample } from "../src/types";

const sample = (t: number, extra: Partial<Sample> = {}): Sample => ({
  t,
  throttle: 0,
  outputs: [1000, 1000, 1000, 1000],
  ...extra,
});

describe("log timing", () => {
  it("uses the explicit acquisition time or falls back to t plus latency", () => {
    expect(sampleAcquiredMs(sample(100, { latencyMs: 40 }))).toBe(140);
    expect(
      sampleAcquiredMs(sample(100, { latencyMs: 40, acquiredTimeMs: 145 })),
    ).toBe(145);
    expect(sampleAcquiredMs(sample(100))).toBe(100);
  });
  it("derives achieved rate from acquisition times and ignores degenerate logs", () => {
    expect(achievedSampleRateHz([])).toBeUndefined();
    expect(achievedSampleRateHz([sample(0)])).toBeUndefined();
    const samples = [0, 50, 100, 150].map((t) =>
      sample(t, { acquiredTimeMs: t + 20 }),
    );
    expect(achievedSampleRateHz(samples)).toBeCloseTo(20);
    const legacy = [0, 240, 480].map((t) => sample(t, { latencyMs: 60 }));
    expect(achievedSampleRateHz(legacy)).toBeCloseTo(1000 / 240);
    expect(achievedSampleRateHz([sample(0), sample(0)])).toBeUndefined();
  });
});
