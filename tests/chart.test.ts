import { describe, expect, it } from "vitest";
import {
  chartEfficiency,
  efficiencySeries,
  metricTimeMs,
  nearestPlottedPoint,
  smoothChartSamples,
  smoothValues,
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
    expect(smoothChartSamples(rows)[1].power).toBeUndefined();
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

describe("chart smoothing", () => {
  it("keeps delayed measurements and held RPM behind a throttle step", () => {
    const rows = Array.from({ length: 31 }, (_, i) => {
      const t = i * 20;
      return {
        t,
        outputs: [],
        commandIssuedMs: t + 2,
        throttle: t < 300 ? 3.5 : 50,
        batteryTimeMs: t + 6,
        hxTimeMs: t - 5,
        motorTelemetryTimeMs: Math.floor(t / 100) * 100 - 10,
        current: t < 340 ? 0 : 3,
        power: t < 340 ? 0 : 12,
        thrustG: t < 360 ? 0 : 24,
        rpm: [t < 400 ? 2000 : 14000],
      };
    });
    for (const result of [rows, smoothChartSamples(rows)]) {
      expect(result.find((r) => r.current)?.t).toBe(340);
      expect(result.find((r) => r.thrustG)?.t).toBe(360);
      expect(result.find((r) => (r.rpm?.[0] ?? 0) > 2000)?.t).toBe(400);
      expect(efficiencySeries(result).findIndex((v) => !!v)).toBe(18);
    }
  });

  it("preserves linear ramps and centers a symmetric spike", () => {
    const times = Array.from({ length: 9 }, (_, index) => index * 100);
    const line = smoothValues(
      times,
      times.map((time) => time / 10),
      250,
    );
    expect(line[3]).toBeCloseTo(30, 6);
    expect(line[4]).toBeCloseTo(40, 6);
    expect(line[5]).toBeCloseTo(50, 6);
    const spike = smoothValues(
      times,
      times.map((time) => (time === 400 ? 10 : 0)),
      250,
    );
    expect(spike[4]).toBeCloseTo(4, 6);
    expect(spike[3]).toBeCloseTo(spike[5]!, 6);
  });

  it("smooths each sensor stream on its own clock and leaves throttle raw", () => {
    const build = (sampleTime: (index: number) => number) =>
      Array.from({ length: 9 }, (_, index) => ({
        t: sampleTime(index),
        commandIssuedMs: index * 100,
        batteryTimeMs: index * 100,
        hxTimeMs: index * 100,
        motorTelemetryTimeMs: index * 100,
        throttle: index < 4 ? 0 : 50,
        outputs: [],
        voltage: 10,
        current: index < 4 ? 0 : 10,
        power: index < 4 ? 0 : 20,
        thrustG: index < 4 ? 0 : 10,
        rpm: [index < 4 ? 0 : 1000],
        escTemperature: [index < 4 ? 20 : 40],
      }));
    const sparse = smoothChartSamples(build((index) => index * 1000));
    const dense = smoothChartSamples(build((index) => index * 100));
    expect(sparse.map((sample) => sample.current)).toEqual(
      dense.map((sample) => sample.current),
    );
    expect(sparse.map((sample) => sample.thrustG)).toEqual(
      dense.map((sample) => sample.thrustG),
    );
    expect(sparse.map((sample) => sample.rpm?.[0])).toEqual(
      dense.map((sample) => sample.rpm?.[0]),
    );
    expect(sparse.map((sample) => sample.escTemperature?.[0])).toEqual(
      dense.map((sample) => sample.escTemperature?.[0]),
    );
    expect(sparse[3].current).toBe(0);
    expect(sparse[4].current).toBe(10);
    expect(sparse[4].power).toBe(20);
    expect(sparse[4].thrustG).toBe(10);
    expect(sparse[4].rpm?.[0]).toBe(1000);
    expect(sparse[4].escTemperature?.[0]).toBe(40);
    expect(sparse[4].throttle).toBe(50);
    expect(sparse.map((sample) => sample.t)).toEqual(
      build((index) => index * 1000).map((sample) => sample.t),
    );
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
