import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import { Simulator } from "../src/device";
import { presets } from "../src/profiles";
import {
  chartExport,
  prepareSweep,
  surface,
  relativeSurface,
  wireGrid,
} from "../src/sweep";
import { sweepStore } from "../src/storage";
import { sweepValue } from "../src/SweepCursor";
import type { Run } from "../src/types";

function run(voltage: number, times = [0, 20, 40]): Run {
  return {
    version: 1,
    id: crypto.randomUUID(),
    startedAt: new Date().toISOString(),
    state: "complete",
    profile: structuredClone(presets[1]),
    selected: [0],
    identity: new Simulator().identity,
    notes: "",
    samples: times.map((t) => ({
      t,
      outputs: [1000],
      throttle: 0,
      voltage,
      current: t,
      thrustG: t,
      power: t * voltage,
    })),
  };
}

it("compares surfaces at the same time and voltage without filling gaps", () => {
  const grid = {
    x: [0, 1, 2],
    y: [3, 4],
    z: [
      [10, 20, null],
      [30, 40, 50],
    ],
  };
  expect(sweepValue(grid, { seconds: 0.5, voltage: 3.5 })).toBe(25);
  expect(sweepValue(grid, { seconds: 1, voltage: 3 })).toBe(20);
  expect(sweepValue(grid, { seconds: 1.5, voltage: 3.5 })).toBeUndefined();
  expect(sweepValue(grid, { seconds: 1, voltage: 4.1 })).toBeUndefined();
});

it("orders rows by first voltage and interpolates on the profile clock without extrapolating", () => {
  const low = run(3, [0, 40]);
  low.samples[1].voltage = 4;
  const grid = surface(
    prepareSweep([run(3.8, [10, 20, 40]), low]),
    "current",
    "g",
    0,
  );
  expect(grid).toEqual({
    x: [0, 0.01, 0.02, 0.04],
    y: [3, 3.8],
    z: [
      [0, 10, 20, 40],
      [null, 10, 20, 40],
    ],
  });
});

it("retains thrust but leaves holes around lost detection, even for a reported zero", () => {
  const low = run(2.9);
  Object.assign(low.samples[1], { cellCount: 0, current: 0, power: 0 });
  const rows = prepareSweep([low, run(4, [0, 10, 20, 30, 40])]);
  for (const metric of ["current", "power", "efficiency"] as const)
    expect(surface(rows, metric, "g", 0).z[0].slice(1, 4)).toEqual([
      null,
      null,
      null,
    ]);
  expect(surface(rows, "thrustG", "g", 0).z[0]).toEqual([0, 10, 20, 30, 40]);
});

it("rejects duplicate voltages, missing readings and incompatible runs", () => {
  const a = run(4),
    b = run(3);
  expect(() => prepareSweep([a, run(4)])).toThrow(/one run/);
  expect(() => prepareSweep([a, run(0)])).toThrow(/positive/);
  expect(() => prepareSweep([a, { ...b, state: "aborted" }])).toThrow(
    /completed/,
  );
  expect(() => prepareSweep([a, { ...b, selected: [1] }])).toThrow(/motor/);
  b.profile.points[0].throttle++;
  expect(() => prepareSweep([a, b])).toThrow(/profile/);
});

it("stores an independent snapshot and removes both directory entry and data", async () => {
  const entry = { id: crypto.randomUUID(), name: "Sweep" };
  const runs = [run(4), run(3)];
  await sweepStore.save(entry, runs);
  runs[0].samples = [];
  expect(await sweepStore.list()).toContainEqual(entry);
  expect((await sweepStore.read(entry.id))[0].samples).toHaveLength(3);
  await sweepStore.remove(entry.id);
  expect(await sweepStore.list()).not.toContainEqual(entry);
  expect(await sweepStore.read(entry.id)).toBeUndefined();
});

it("scales each net by peak magnitude and keeps original values and gaps", () => {
  const grid = {
    x: [0, 1],
    y: [3, 4],
    z: [
      [-2, null],
      [0, 4],
    ],
  };
  const scaled = relativeSurface(grid);
  expect(scaled.z).toEqual([
    [-50, null],
    [0, 100],
  ]);
  expect(grid.z[0][0]).toBe(-2);
  expect(wireGrid(scaled).z).toEqual([
    -50,
    null,
    null,
    0,
    100,
    null,
    -50,
    0,
    null,
    null,
    100,
    null,
  ]);
  expect(relativeSurface({ ...grid, z: [[0, null]] }).z).toEqual([[0, null]]);
});

it("renames a chart without rewriting its snapshot and rejects blank titles", async () => {
  const entry = {
    id: crypto.randomUUID(),
    name: "First",
    description: "3 runs",
  };
  const runs = [run(3), run(3.5), run(4)];
  await sweepStore.save(entry, runs);
  await sweepStore.rename(entry.id, "  Second  ");
  await expect(sweepStore.rename(entry.id, " ")).rejects.toThrow(/title/);
  expect(await sweepStore.list()).toContainEqual({ ...entry, name: "Second" });
  expect(await sweepStore.read(entry.id)).toEqual(runs);
  await sweepStore.remove(entry.id);
  await expect(sweepStore.rename(entry.id, "Third")).rejects.toThrow(
    /not found/,
  );
});
it("compares separate charts against the same measurement peak", () => {
  const grid = {
    x: [0, 1],
    y: [3, 4],
    z: [
      [0, 4],
      [1, 2],
    ],
  };
  expect(relativeSurface(grid, 8).z).toEqual([
    [0, 50],
    [12.5, 25],
  ]);
});

it("exports portable layers without device, calibration or notes", () => {
  const runs = [run(4), run(3), run(2.8)];
  runs[0].identity.uid = "private-id";
  runs[0].notes = "private-notes";
  runs[0].samples[0].raw = 100;
  const text = JSON.stringify(chartExport("My chart", runs));
  expect(text).not.toMatch(/private-id|private-notes|"raw"|calibration/);
  const chart = JSON.parse(text);
  expect(chart.kind).toBe("vbat-3d-v1");
  expect(chart.layers.map((r: Run) => r.samples[0].voltage)).toEqual([
    4, 3, 2.8,
  ]);
  expect(chart.layers[0].simulated).toBe(true);
});
