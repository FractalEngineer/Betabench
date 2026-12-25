import test from "node:test";
import assert from "node:assert/strict";
import { audit, compare } from "./audit-runs.mjs";

function example() {
  return {
    timing: "profile-synchronous-v1",
    sampleRateHz: 50,
    profile: {
      points: [0, 45, 100].map((timeMs) => ({ timeMs, throttle: 0 })),
    },
    samples: [0, 20, 40, 45, 60, 80].map((t) => ({
      t,
      throttle: 0,
      commandTimeMs: t,
      latencyMs: 4,
      batteryTimeMs: t + 1,
    })),
  };
}

test("reports actual delays and separates mandatory points from grid loss", () => {
  const r = example();
  r.samples.splice(2, 2);
  r.samples.at(-1).acquiredTimeMs = 105;
  const a = audit(r);
  assert.deepEqual(a.coverage, {
    gridSlots: 5,
    missedGrid: 1,
    missingBoundariesMs: [45],
  });
  assert.equal(a.afterProfile, 1);
  assert.equal(a.completionGapMs.max, 41);
  assert.equal(a.completionDelayMs.p95, 25);
  assert.equal(a.exactUniformGridHz, null);
});

test("retains clock reversals, counts held and unseen HX sequences across timer wrap", () => {
  const r = example();
  const seq = [8, 9, 9, 11, 12, 13];
  const times = [10, 30, 29.9, 70, 90, 110];
  r.samples.forEach((s, i) =>
    Object.assign(s, {
      hxSequence: seq[i],
      fcTime: ((seq[i] - 9) * 20000) >>> 0,
      hxTimeMs: times[i],
    }),
  );
  const a = audit(r);
  assert.equal(a.hxCapture.repeated, 1);
  assert.equal(a.hxCapture.unseen, 1);
  assert.equal(a.hxCapture.meanMsPerAdvanceByInterval.p50, 20);
  assert.equal(a.streams.hxTimeMs.backwards, 1);
});

test("does not fill missing data or pair different command schedules", () => {
  const a = example(),
    b = example();
  delete b.samples[0].latencyMs;
  b.samples[2].batteryTimeMs -= 3;
  assert.equal(audit(b).completionHz, null);
  assert.equal(audit(b).hxCapture, null);
  assert.equal(compare(a, b).absoluteDifferenceMs.hxTimeMs, null);
  assert.equal(compare(a, b).absoluteDifferenceMs.batteryTimeMs.p95, 3);
  b.profile.points[1].minimum = true;
  assert.ok(compare(a, b).skipped);
  b.profile = a.profile;
  b.samples[1].commandTimeMs = 0;
  assert.ok(compare(a, b).skipped);
  b.samples.reverse();
  assert.throws(() => audit(b), /ordered rows/);
});
