import type { Run, Sample } from "./types";

// Older Worker recordings mixed two timeOrigin epochs. The first dispatched
// command identifies zero on the page clock. Leave original rows untouched.
export function clockCorrectionMs(run: Run) {
  const first = run.samples[0];
  return run.playback?.clock === "worker" &&
    run.playback.sampleDepth === undefined &&
    first?.t === 0 &&
    first.commandTimeMs === 0 &&
    first.commandIssuedMs !== undefined &&
    first.commandIssuedMs < -1 &&
    (first.acquiredTimeMs ?? 0) < 0
    ? -first.commandIssuedMs
    : 0;
}

export function missingBattery(s: Sample) {
  return (
    s.reportedCurrent !== undefined &&
    (s.cellCount === 0 || s.batteryState === 3 || s.batteryState === 4)
  );
}

// A sudden collapse to exactly zero on the 1S voltage rebound followed by
// a discontinuous restart is consistent with Betaflight losing cell detection.
// Old files lack the explicit flags. Treat this as a warning, never erase data.
export function suspectedDropouts(samples: Sample[]) {
  const spans: { start: number; end: number }[] = [];
  for (let i = 1; i < samples.length; i++) {
    const s = samples[i];
    if (
      s.cellCount !== undefined ||
      s.current !== 0 ||
      (samples[i - 1].current ?? 0) < 0.4 ||
      !(s.voltage !== undefined && s.voltage > 4.3 && s.voltage <= 6)
    )
      continue;
    let j = i + 1;
    while (j < samples.length && samples[j].current === 0) j++;
    if (
      j < samples.length &&
      samples[j].t - s.t >= 200 &&
      (samples[j].current ?? 0) >= 0.4
    )
      spans.push({ start: s.t, end: samples[j].t });
    i = j - 1;
  }
  return spans;
}

// Each request brackets the FC's reply creation. Subtract HX age to bracket
// readout. Estimate the local offset over short windows, then interpolate
// offsets (never sensor values) to follow FC oscillator drift. This preserves
// the microsecond spacing between FC readings even when USB replies bunch up.
function alignHx(rows: Sample[]) {
  const anchors: { x: number; offset: number }[] = [];
  const ticks: number[] = [];
  let previous: number | undefined,
    x = 0,
    start = 0,
    lower = -Infinity,
    upper = Infinity;
  function finish() {
    if (Number.isFinite(lower) && Number.isFinite(upper) && lower <= upper + 5)
      anchors.push({ x: (start + x) / 2, offset: (lower + upper) / 2 });
    lower = -Infinity;
    upper = Infinity;
  }
  for (const s of rows) {
    if (
      s.fcTime === undefined ||
      s.hxTimeMs === undefined ||
      !s.hxSequence ||
      s.hxAgeMs === undefined ||
      s.hxAgeMs > 250
    )
      return;
    if (previous !== undefined) {
      const dt = ((s.fcTime - previous) >>> 0) / 1000;
      if (dt > 1000) return;
      if (x - start >= 2000) {
        finish();
        start = x + dt;
      }
      x += dt;
    }
    previous = s.fcTime;
    ticks.push(x);
    const request = s.sampleRequestedMs ?? s.commandIssuedMs;
    if (request === undefined) return;
    if (s.hxTimeMs > 0) {
      lower = Math.max(lower, request - s.hxAgeMs - x);
      upper = Math.min(upper, s.hxTimeMs - x);
    }
  }
  finish();
  if (!anchors.length || rows.length < 10) return;
  let j = 0;
  const aligned = ticks.map((tick) => {
    while (j + 1 < anchors.length && anchors[j + 1].x <= tick) j++;
    const a = anchors[j],
      b = anchors[j + 1];
    const offset = b
      ? a.offset +
        Math.max(0, (tick - a.x) / (b.x - a.x)) * (b.offset - a.offset)
      : a.offset;
    return Math.max(0, tick + offset);
  });
  if (
    aligned.some(
      (t, i) =>
        (i && t < aligned[i - 1]) ||
        t > (rows[i].acquiredTimeMs ?? Infinity) + 2 ||
        Math.abs(t - rows[i].hxTimeMs!) > 100,
    )
  )
    return;
  rows.forEach((s, i) => (s.hxTimeMs = aligned[i]));
}

export function analysisSamples(run: Run) {
  if (!run.playback || run.identity.simulated) return run.samples;
  const shift = clockCorrectionMs(run);
  const rows = run.samples.map((s) => {
    const row = { ...s };
    if (shift) {
      for (const key of [
        "commandIssuedMs",
        "acquiredTimeMs",
        "latencyMs",
        "batteryTimeMs",
        "motorTelemetryTimeMs",
        "hxTimeMs",
      ] as const) {
        const v = s[key];
        if (
          v !== undefined &&
          !(
            v === 0 &&
            (key === "batteryTimeMs" ||
              key === "motorTelemetryTimeMs" ||
              key === "hxTimeMs")
          )
        )
          row[key] = v + shift;
      }
    }
    return row;
  });
  if (run.identity.hx711) alignHx(rows);
  return rows;
}
