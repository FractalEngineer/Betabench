import { expect, it } from "vitest";
import {
  analysisSamples,
  clockCorrectionMs,
  suspectedDropouts,
} from "../src/capture";
import { Simulator } from "../src/device";
import { presets } from "../src/profiles";
import type { Run } from "../src/types";

function log(): Run {
  const identity = { ...new Simulator().identity, simulated: false };
  return {
    id: "clock",
    version: 1,
    state: "complete",
    profile: presets[0],
    startedAt: "",
    identity,
    selected: [1],
    notes: "",
    sampleRateHz: 50,
    playback: {
      clock: "worker",
      commandCount: 20,
      commandHz: 100,
      maxCommandDelayMs: 0,
    },
    samples: Array.from({ length: 20 }, (_, i) => {
      const t = i * 20,
        issued = t - 112,
        acquired = issued + 6 + (i % 4) * 4;
      return {
        t,
        commandTimeMs: t,
        commandIssuedMs: issued,
        acquiredTimeMs: acquired,
        latencyMs: acquired - t,
        throttle: 3.5,
        outputs: [1000, 1036],
        batteryTimeMs: Math.max(0, acquired),
        hxTimeMs: Math.max(0, acquired - 4),
        hxSequence: i + 1,
        hxAgeMs: 4,
        fcTime: (0xffff3000 + t * 1000) >>> 0,
        thrustG: i,
      };
    }),
  };
}
it("rebases only affected Worker logs and retains FC spacing through rollover", () => {
  const run = log();
  const copy = structuredClone(run);
  const aligned = analysisSamples(run);
  expect(clockCorrectionMs(run)).toBe(112);
  expect(aligned[0]).toMatchObject({
    commandIssuedMs: 0,
    acquiredTimeMs: 6,
    latencyMs: 6,
  });
  expect(aligned[10].batteryTimeMs).toBe(214);
  expect(aligned[11].hxTimeMs! - aligned[10].hxTimeMs!).toBeCloseTo(20);
  expect(aligned[11].thrustG).toBe(11);
  expect(run).toEqual(copy);
  run.playback!.sampleDepth = 2;
  expect(clockCorrectionMs(run)).toBe(0);
});
it("flags abrupt current gaps on 1S rebound, preserving every raw value", () => {
  const s = log().samples;
  s.forEach((x, i) => {
    x.voltage = i < 8 ? 4.46 : 3.92;
    x.current = i === 0 ? 1.93 : i < 17 ? 0 : 2.44;
  });
  expect(suspectedDropouts(s)).toEqual([{ start: 20, end: 340 }]);
  expect(s[1].current).toBe(0);
  s[1].cellCount = 1;
  expect(suspectedDropouts(s)).toEqual([]);
  s[1].cellCount = undefined;
  s[0].current = 0.03;
  expect(suspectedDropouts(s)).toEqual([]);
});
