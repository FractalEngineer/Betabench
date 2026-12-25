// Read-only timing diagnostics for BetaBench JSON and unmodified CrowdBench
// records. No interpolation, inferred latency, offset fitting or legacy repair.
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";

const clocks = ["batteryTimeMs", "hxTimeMs", "motorTelemetryTimeMs"];
const finite = Number.isFinite;
const round = (v) => Number(v.toFixed(4));
const delta = (a, b) => (finite(a) && finite(b) ? a - b : undefined);
const diffs = (a) => a.slice(1).map((v, i) => delta(v, a[i]));
const completion = (s) =>
  s.acquiredTimeMs ?? (finite(s.latencyMs) ? s.t + s.latencyMs : undefined);

function stats(values) {
  const a = values.filter(finite).sort((a, b) => a - b);
  if (!a.length) return null;
  const q = (p) => round(a[Math.ceil(a.length * p) - 1]);
  return {
    n: a.length,
    min: round(a[0]),
    p50: q(0.5),
    p95: q(0.95),
    p99: q(0.99),
    max: q(1),
  };
}

function hxCapture(samples) {
  const seq = samples.map((s) => s.hxSequence);
  if (
    !seq.some(Boolean) ||
    !seq.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffffffff)
  )
    return null;
  let repeated = 0,
    unseen = 0,
    discontinuities = 0;
  const intervals = [];
  for (let i = 1; i < seq.length; i++) {
    if (seq[i - 1] === 0 && seq[i] !== 1) continue;
    if (seq[i] === 0 && seq[i - 1] !== 0xffffffff) {
      discontinuities++;
      continue;
    }
    const advance = (seq[i] - seq[i - 1]) >>> 0;
    if (advance === 0) {
      repeated++;
      continue;
    }
    if (advance >= 0x80000000) {
      discontinuities++;
      continue;
    }
    unseen += advance - 1;
    const dt = delta(samples[i].fcTime, samples[i - 1].fcTime);
    if (
      dt !== undefined &&
      seq[i - 1] !== 0 &&
      seq[i] !== 0 &&
      dt >>> 0 < 0x80000000
    )
      intervals.push((dt >>> 0) / 1000 / advance);
  }
  return {
    repeated,
    unseen,
    discontinuities,
    meanMsPerAdvanceByInterval: stats(intervals),
  };
}

function coverage(r, duration) {
  const hz = r.sampleRateHz;
  if (
    r.timing !== "profile-synchronous-v1" ||
    !finite(hz) ||
    hz < 5 ||
    hz > 100 ||
    !finite(duration) ||
    duration <= 0 ||
    duration > 3600000
  )
    return null;
  const rows = r.samples;
  const boundaries = [...new Set(r.profile.points.map((p) => p.timeMs))].filter(
    (t) => t < duration,
  );
  const count = Math.ceil((duration * hz) / 1000 - 1e-9);
  let i = 0,
    missedGrid = 0;
  for (let slot = 0; slot < count; slot++) {
    const t = (slot * 1000) / hz;
    while (i < rows.length && rows[i].t < t - 1e-6) i++;
    if (i === rows.length || Math.abs(rows[i].t - t) > 1e-6) missedGrid++;
  }
  const missingBoundariesMs = boundaries.filter(
    (t) => !rows.some((s) => Math.abs(s.t - t) <= 1e-6),
  );
  return { gridSlots: count, missedGrid, missingBoundariesMs };
}

function checkRows(r) {
  if (
    !Array.isArray(r.samples) ||
    r.samples.length < 2 ||
    r.samples.some(
      (s, i, a) =>
        !finite(s?.t) ||
        s.t < 0 ||
        !finite(s.throttle) ||
        (i && s.t <= a[i - 1].t),
    )
  )
    throw Error(
      "Need at least two ordered rows with finite throttle and strictly increasing nonnegative t",
    );
}

export function audit(r) {
  checkRows(r);
  const s = r.samples,
    times = s.map(completion),
    span = delta(times.at(-1), times[0]);
  const duration = r.profile?.points?.at(-1)?.timeMs;
  const grid =
    finite(duration) && duration > 0 && duration <= 3600000
      ? Array.from({ length: 20 }, (_, i) => 5 + i * 5).find(
          (hz) =>
            s.length === Math.ceil((duration * hz) / 1000 - 1e-9) &&
            s.every((x, i) => Math.abs(x.t - (i * 1000) / hz) < 1e-6),
        )
      : undefined;
  const voltage = stats(s.map((x) => x.voltage));
  const gaps = diffs(times);
  return {
    timing: r.timing ?? null,
    state: r.state ?? null,
    simulated: r.identity?.simulated ?? null,
    rows: s.length,
    requestedHz: r.sampleRateHz ?? null,
    exactUniformGridHz: grid ?? null,
    coverage: coverage(r, duration),
    completionHz:
      span > 0 && times.every(finite) && gaps.every((g) => g >= 0)
        ? round((1000 * (s.length - 1)) / span)
        : null,
    completionGapMs: stats(gaps),
    simultaneousCompletions: gaps.filter((g) => g === 0).length,
    completionDelayMs: stats(s.map((x, i) => delta(times[i], x.t))),
    afterProfile:
      finite(duration) && times.every(finite)
        ? times.filter((t) => t > duration).length
        : null,
    commandLabelAgeMs: stats(s.map((x) => delta(x.t, x.commandTimeMs))),
    playback: r.playback ?? null,
    sampledCommandDelayMs: stats(
      s.map((x) => delta(x.commandIssuedMs, x.commandTimeMs)),
    ),
    requestToCompletionMs: stats(
      s.map((x, i) => delta(times[i], x.sampleRequestedMs)),
    ),
    noBatteryRows: s.filter((x) => x.cellCount === 0).length,
    fcOutputRows: s.filter((x) => x.fcOutputs?.length).length,
    hxCapture: r.identity?.simulated ? null : hxCapture(s),
    invalidHxRows: s.some((x) => typeof x.hxValid === "boolean")
      ? s.filter((x) => x.hxValid === false).length
      : null,
    missingThrustRows: s.filter((x) => !finite(x.thrustG)).length,
    voltage,
    peakVoltageSlotMs: voltage
      ? round(
          s.find((x) => finite(x.voltage) && round(x.voltage) === voltage.max)
            .t,
        )
      : null,
    streams: Object.fromEntries(
      clocks.map((k) => {
        const gaps = diffs(s.map((x) => x[k])),
          offset = s.map((x) => delta(x[k], x.t));
        return [
          k,
          !offset.some(finite)
            ? null
            : {
                offsetMs: stats(offset),
                beforeSlot: offset.filter((v) => v < 0).length,
                backwards: gaps.filter((v) => v < 0).length,
                advancingGapMs: stats(gaps.filter((v) => v > 1)),
              },
        ];
      }),
    ),
  };
}

// Equal labels let us measure the disagreement of recorded time estimates.
// The clocks alone cannot tell us whether two physical stimuli matched.
export function compare(a, b) {
  checkRows(a);
  checkRows(b);
  const shape = (r) =>
    r.profile?.points?.map((p) => [p.timeMs, p.throttle, !!p.minimum]);
  if (
    a.timing !== "profile-synchronous-v1" ||
    b.timing !== a.timing ||
    !shape(a)?.length ||
    JSON.stringify(shape(a)) !== JSON.stringify(shape(b)) ||
    a.samples.length !== b.samples.length ||
    a.samples.some(
      (x, i) =>
        !finite(x.commandTimeMs) ||
        ["t", "throttle", "commandTimeMs"].some(
          (k) => x[k] !== b.samples[i][k],
        ),
    )
  )
    return {
      skipped:
        "Different or missing synchronous profile, slots or command labels",
    };
  return {
    pairedRows: a.samples.length,
    absoluteDifferenceMs: Object.fromEntries(
      clocks.map((k) => [
        k,
        stats(a.samples.map((x, i) => Math.abs(delta(x[k], b.samples[i][k])))),
      ]),
    ),
  };
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.error(
      "Usage: node scripts/audit-runs.mjs run.json [other.json ...]",
    );
    process.exitCode = 1;
  }
  let first;
  const results = [];
  for (const file of files) {
    try {
      const r = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
      results.push({
        file: basename(file),
        ...audit(r),
        vsFirst: first ? compare(first, r) : undefined,
      });
      first ??= r;
    } catch (error) {
      console.error(file, error.message);
      process.exitCode = 1;
    }
  }
  console.log(JSON.stringify(results, null, 2));
}
