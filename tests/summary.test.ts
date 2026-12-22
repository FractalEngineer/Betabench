import { describe, expect, it } from "vitest";
import { presets } from "../src/profiles";
import { summarizeRun } from "../src/summary";
import type { Run, Sample } from "../src/types";

const run = (samples: Sample[]): Run => ({
  version: 1,
  id: "run",
  startedAt: "2026-12-22T12:00:00.000Z",
  state: "complete",
  profile: structuredClone(presets[0]),
  selected: [0],
  identity: {
    name: "test",
    version: "1",
    api: "1.42",
    motorCount: 4,
    hx711: true,
    simulated: false,
    usbMotorKill: true,
    voltageSource: 0,
    currentSource: 0,
  },
  notes: "",
  samples,
});

const sample = (
  t: number,
  throttle: number,
  thrustG: number,
  current: number,
  power: number,
): Sample => ({
  t,
  throttle,
  thrustG,
  current,
  power,
  outputs: [1000, 1000, 1000, 1000],
});

describe("saved run summary", () => {
  it("averages +/-100 ms around the midpoint of the last full-throttle hold", () => {
    const samples = [
      sample(12180, 100, 180, 4, 30),
      sample(12990, 100, 170, 8.6, 70),
      sample(22880, 100, 200, 9, 75),
      sample(22920, 100, 160, 6.5, 54),
      sample(23000, 100, 160.4, 6.52, 54.2),
      sample(23060, 100, 159.6, 6.48, 53.8),
      sample(23120, 100, 200, 9, 75),
    ];

    const summary = summarizeRun(run(samples));
    expect(summary.basis).toBe("held");
    expect(summary.thrustG).toBeCloseTo(160, 1);
    expect(summary.current).toBeCloseTo(6.5, 2);
    expect(summary.power).toBeCloseTo(54, 1);
    expect(summary.efficiency).toBeCloseTo(160 / 54, 3);
  });

  it("falls back to the peak sample when the profile has no sustained hold", () => {
    const samples = [
      sample(0, 0, 0, 0.3, 2.5),
      sample(100, 25, 30, 0.9, 7.5),
      sample(200, 50, 75, 2.2, 18),
      sample(300, 75, 120, 4.1, 34),
      sample(400, 100, 164, 6.3, 52),
    ];
    const summary = summarizeRun(run(samples));
    expect(summary).toEqual({
      basis: "peak",
      thrustG: 164,
      current: 6.3,
      power: 52,
      efficiency: 164 / 52,
    });
  });

  it("ignores a low-output hold when a later ramp reaches higher thrust", () => {
    const samples: Sample[] = [];
    for (let t = 0; t <= 2000; t += 20)
      samples.push(sample(t, 3.5, 0.1, 0.3, 2.5));
    for (let t = 2200; t <= 4000; t += 20) {
      const throttle = ((t - 2200) / 1800) * 100;
      samples.push(
        sample(t, throttle, throttle * 1.6, throttle * 0.06, throttle * 0.5),
      );
    }
    const summary = summarizeRun(run(samples));
    expect(summary.basis).toBe("peak");
    expect(summary.thrustG).toBeCloseTo(160, 1);
  });

  it("keeps missing summaries empty", () => {
    const empty = sample(0, 0, 0, 1, 8);
    delete empty.thrustG;
    expect(summarizeRun(run([empty]))).toEqual({
      basis: "peak",
    });
  });
});
