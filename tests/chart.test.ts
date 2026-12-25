import { describe, expect, it } from "vitest";
import {
  plotSeries,
  chartEfficiency,
  efficiencySeries,
  metricTimeMs,
  nearestPlottedPoint,
  curveControls,
  smoothTrace,
  pointerDelta,
  curveValue,
  zoomTimeRange,
  type Metric,
  type PlottedCurve,
} from "../src/MeasurementsChart";
import type { Sample } from "../src/types";

const sample: Sample = {
  t: 1000,
  batteryTimeMs: 960,
  motorTelemetryTimeMs: 975,
  hxTimeMs: 920,
  throttle: 50,
  outputs: [1000, 1000, 1000, 1000],
};

describe("chart timeline", () => {
  it.each([0, 1, 5, 10])(
    "matches a full redraw with incremental smoothing at radius %i",
    (smooth) => {
      const samples = Array.from({ length: 120 }, (_, i) => ({
        ...sample,
        t: i * 10,
        throttle: i < 65 ? 10 : 50,
        batteryTimeMs: i * 10 + 12,
        hxTimeMs: i * 10,
        motorTelemetryTimeMs: Math.floor(i / 2) * 20,
        thrustG: Math.sin(i) + 4,
        power: i === 51 ? undefined : 4 + i / 10,
        rpm: [Math.floor(i / 2) * 100],
      }));
      const item = { id: "live", name: "Test", samples, motors: [0] };
      const metrics: Metric[] = [
        "throttle",
        "power",
        "rpm",
        "thrustG",
        "efficiency",
      ];
      const first = plotSeries(
        { ...item, samples: samples.slice(0, 70) },
        0,
        metrics,
        "g",
        smooth,
      );
      const next = plotSeries(item, 0, metrics, "g", smooth, first);
      expect(next._curves[0].points[0]).toBe(first._curves[0].points[0]);
      expect(next).toEqual(plotSeries(item, 0, metrics, "g", smooth));
    },
  );
  it("plots each stream at its own acquisition time and falls back to t", () => {
    expect(metricTimeMs(sample, "throttle")).toBe(1000);
    expect(metricTimeMs({ ...sample, commandIssuedMs: 1002 }, "throttle")).toBe(
      1002,
    );
    expect(metricTimeMs(sample, "voltage")).toBe(960);
    expect(metricTimeMs(sample, "current")).toBe(960);
    expect(metricTimeMs(sample, "power")).toBe(960);
    expect(metricTimeMs(sample, "rpm")).toBe(975);
    expect(metricTimeMs(sample, "escTemp")).toBe(975);
    expect(metricTimeMs(sample, "thrustG")).toBe(920);
    expect(metricTimeMs(sample, "efficiency")).toBe(920);
    expect(
      metricTimeMs(
        { ...sample, batteryTimeMs: undefined, hxTimeMs: undefined },
        "thrustG",
      ),
    ).toBe(1000);
  });
});

describe("chart efficiency", () => {
  it("keeps missing battery detections blank even beside valid power", () => {
    const rows = [0, 20, 40].map((t) => ({
      ...sample,
      t,
      hxTimeMs: t,
      batteryTimeMs: t,
      thrustG: 20,
      power: t === 20 ? undefined : 4,
    }));
    expect(efficiencySeries(rows)[1]).toBeUndefined();
  });
  it("draws zero for zero power and preserves genuinely missing data", () => {
    expect(chartEfficiency({ ...sample, thrustG: 20, power: 0 })).toBe(0);
    expect(chartEfficiency({ ...sample, thrustG: 20, power: 0.5 })).toBe(0);
    expect(chartEfficiency({ ...sample, thrustG: 20, power: 10 })).toBe(2);
    expect(
      chartEfficiency({ ...sample, thrustG: undefined, power: 10 }),
    ).toBeUndefined();
    expect(
      chartEfficiency({ ...sample, thrustG: 20, power: undefined }),
    ).toBeUndefined();
  });
  it("fades efficiency in smoothly across the low-power gate", () => {
    const low = chartEfficiency({ ...sample, thrustG: 20, power: 1 }) ?? 0;
    const full = chartEfficiency({ ...sample, thrustG: 20, power: 2 }) ?? 0;
    expect(low).toBeGreaterThan(0);
    expect(low).toBeLessThan(full);
    expect(full).toBe(10);
  });
  it("does not average future thrust into efficiency when Smooth is off", () => {
    const points = [
      [0, 0, 0],
      [20, 10, 0.5],
      [40, 12, 2],
      [60, 10, 2],
      [80, 12, 2],
      [100, 0, 0],
    ].map(([t, thrustG, power]) => ({
      ...sample,
      t,
      batteryTimeMs: t,
      hxTimeMs: t,
      thrustG,
      power,
    }));
    const values = efficiencySeries(points);
    expect(values).toEqual([0, 0, 6, 5, 6, 0]);
  });
  it("pairs thrust with the latest power available at the load-cell timestamp", () => {
    const points: Sample[] = [
      {
        t: 0,
        batteryTimeMs: 0,
        hxTimeMs: 0,
        throttle: 0,
        outputs: [],
        thrustG: 0,
        power: 10,
      },
      {
        t: 500,
        batteryTimeMs: 500,
        hxTimeMs: 250,
        throttle: 0,
        outputs: [],
        thrustG: 15,
        power: 50,
      },
    ];
    expect(efficiencySeries(points)[1]).toBeCloseTo(15 / 10, 6);
  });
});

describe("graphical smoothing", () => {
  const points = [0, 5, 8, 1, 1, 10].map((value, i) => ({
    seconds: [0, 0.01, 0.05, 0.06, 0.2, 0.22][i],
    value,
    seriesIndex: 0,
    sampleIndex: i,
    metric: "current" as const,
  }));
  it("passes through every observation, without overshooting or moving peaks", () => {
    for (const radius of [0, 1]) {
      const curve = points.map((p, i) => ({
        ...p,
        controls: i && radius ? curveControls(points, i) : undefined,
      }));
      for (const [i, p] of curve.entries()) {
        expect(curveValue(curve, p.seconds)).toBe(p.value);
        if (!i) continue;
        const a = curve[i - 1];
        for (let j = 1; j < 20; j++) {
          const value = curveValue(
            curve,
            a.seconds + ((p.seconds - a.seconds) * j) / 20,
          )!;
          expect(value).toBeGreaterThanOrEqual(
            Math.min(a.value, p.value) - 1e-9,
          );
          expect(value).toBeLessThanOrEqual(Math.max(a.value, p.value) + 1e-9);
        }
      }
    }
  });
  it("progressively rounds spikes at the same timestamp", () => {
    const line = Array.from({ length: 41 }, (_, seconds) => ({
      ...points[0],
      seconds,
      value: seconds === 20 ? 10 : 0,
    }));
    let lastPeak = 10;
    for (let radius = 1; radius <= 10; radius++) {
      const trace = line.map((p) => ({ ...p }));
      smoothTrace(trace, radius);
      const peak = trace[20].value;
      if (radius === 1) expect(peak).toBe(10);
      else expect(peak).toBeLessThan(lastPeak);
      lastPeak = peak;
      expect(Math.max(...trace.map((p) => p.value))).toBe(peak);
      expect(trace[19].value).toBeCloseTo(trace[21].value);
      expect(trace.map((p) => p.seconds)).toEqual(line.map((p) => p.seconds));
    }
  });
  it("preserves irregular linear ramps and isolates gaps and steps", () => {
    const ramp = points.map((p) => ({ ...p, value: 3 * p.seconds + 1 }));
    smoothTrace(ramp, 5);
    ramp.forEach((p) => expect(p.value).toBeCloseTo(3 * p.seconds + 1));
    for (const boundary of ["hold", "gap"]) {
      const step = points.map((p, i) => ({
        ...p,
        value: i < 3 ? 0 : 1,
        [boundary]: i === 3,
      }));
      smoothTrace(step, 10);
      expect(step.map((p) => p.value)).toEqual([0, 0, 0, 1, 1, 1]);
    }
  });
  it("compares the snapped reading to its own curve at the pin", () => {
    const curve = {
      key: "amps",
      metric: "current" as const,
      seriesIndex: 0,
      points,
    };
    expect(pointerDelta(curve, points[2], 0.01)).toEqual({
      deltaMs: 40,
      deltaPercent: 60,
    });
    expect(pointerDelta(curve, points[1], 0.05)).toEqual({
      deltaMs: -40,
      deltaPercent: -37.5,
    });
    expect(pointerDelta(curve, points[1], 0).deltaPercent).toBeUndefined();
  });
  it("holds across command edges and leaves gaps blank", () => {
    expect(curveValue([points[0], { ...points[1], hold: true }], 0.005)).toBe(
      0,
    );
    expect(
      curveValue([points[0], { ...points[1], gap: true }], 0.005),
    ).toBeUndefined();
  });
});

describe("chart zoom", () => {
  it("zooms around the pointer and clamps to the full time range", () => {
    const full: [number, number] = [0, 10];
    expect(zoomTimeRange(full, full, 0.5, 0.5)).toEqual([2.5, 7.5]);
    expect(zoomTimeRange([2.5, 7.5], full, 0, 0.5)).toEqual([2.5, 5]);
    expect(zoomTimeRange([2.5, 7.5], full, 1, 0.5)).toEqual([5, 7.5]);
    expect(zoomTimeRange([2.5, 7.5], full, 0.5, 2)).toBeUndefined();
    const minimum = zoomTimeRange(full, full, 0.5, 0.0001);
    expect(minimum?.[0]).toBeCloseTo(4.9, 6);
    expect(minimum?.[1]).toBeCloseTo(5.1, 6);
  });
});

describe("locked chart pointer", () => {
  const curves: PlottedCurve[] = [
    {
      key: "current-line",
      metric: "current",
      seriesIndex: 0,
      points: [
        {
          seconds: 1,
          value: 1,
          seriesIndex: 0,
          sampleIndex: 0,
          metric: "current",
        },
        {
          seconds: 2,
          value: 2,
          seriesIndex: 0,
          sampleIndex: 1,
          metric: "current",
        },
      ],
    },
    {
      key: "power-line",
      metric: "power",
      seriesIndex: 1,
      points: [
        {
          seconds: 1.02,
          value: 10,
          seriesIndex: 1,
          sampleIndex: 0,
          metric: "power",
        },
      ],
    },
  ];
  const xScale = (value: number) => value * 100;
  const yScale = (metric: Metric) =>
    metric === "current"
      ? (value: number) => 200 - value * 20
      : (value: number) => 190 - value * 4;

  it("snaps the free pointer to the nearest plotted sample across curves", () => {
    const first = nearestPlottedPoint(curves, 104, 177, xScale, yScale);
    expect(first?.curve.key).toBe("current-line");
    expect(first?.point.sampleIndex).toBe(0);
    expect(first?.x).toBe(100);
    expect(first?.y).toBe(180);

    const second = nearestPlottedPoint(curves, 195, 161, xScale, yScale);
    expect(second?.point.sampleIndex).toBe(1);
  });

  it("ignores curves without an available y scale", () => {
    const nearest = nearestPlottedPoint(curves, 104, 177, xScale, (metric) =>
      metric === "power" ? yScale(metric) : undefined,
    );
    expect(nearest?.curve.key).toBe("power-line");
  });

  it("ignores plotted points outside the visible plot area", () => {
    const nearest = nearestPlottedPoint(curves, 195, 161, xScale, yScale, {
      x: 99,
      y: 0,
      width: 2,
      height: 220,
    });
    expect(nearest?.curve.key).toBe("current-line");
    expect(nearest?.point.sampleIndex).toBe(0);
  });
});
