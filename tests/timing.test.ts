import { describe, expect, it } from "vitest";
import {
  achievedSampleRateHz,
  expectedSampleCount,
  missedLogRate,
  sampleAcquiredMs,
} from "../src/timing";
import { presets } from "../src/profiles";
import type { Run, Sample } from "../src/types";
import { Simulator } from "../src/device";

const sample = (t: number, extra: Partial<Sample> = {}): Sample => ({
  t,
  throttle: 0,
  outputs: [1000, 1000, 1000, 1000],
  ...extra,
});

describe("log timing", () => {
  it("warns for missing slots and visibly low rates on completed runs", () => {
    const run: Run = {
      id: "test",
      version: 1,
      state: "complete",
      profile: presets[1],
      selected: [0],
      notes: "",
      startedAt: "",
      identity: new Simulator().identity,
      sampleRateHz: 25,
      achievedSampleRateHz: 24.998,
      samples: Array.from({ length: 300 }, (_, i) => sample(i * 40)),
    };
    expect(missedLogRate(run)).toBe(false);
    expect(missedLogRate({ ...run, achievedSampleRateHz: 24.9 })).toBe(true);
    expect(missedLogRate({ ...run, samples: run.samples.slice(1) })).toBe(true);
    expect(missedLogRate({ ...run, state: "aborted", samples: [] })).toBe(
      false,
    );
  });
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
  it("estimates grid samples plus off-grid profile boundaries", () => {
    expect(expectedSampleCount(presets[0], 20)).toBe(560);
    expect(expectedSampleCount(presets[0], 50)).toBe(1400);
    expect(expectedSampleCount(presets[1], 50)).toBe(600);
    const offGrid = {
      ...presets[1],
      id: "off-grid",
      points: [
        { id: "a", timeMs: 0, throttle: 0 },
        { id: "b", timeMs: 130, throttle: 50 },
        { id: "c", timeMs: 270, throttle: 50 },
        { id: "d", timeMs: 430, throttle: 0 },
        { id: "e", timeMs: 500, throttle: 0 },
      ],
    };
    expect(expectedSampleCount(offGrid, 20)).toBe(13);
    expect(expectedSampleCount(offGrid, 50)).toBe(28);
  });
});
