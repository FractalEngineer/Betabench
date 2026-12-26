import "fake-indexeddb/auto";
import { describe, it, expect } from "vitest";
import { store, csv, exportFilename, validateRun } from "../src/storage";
import { presets } from "../src/profiles";
import { Simulator } from "../src/device";
import type { Run } from "../src/types";
const run = (): Run => ({
  version: 1,
  id: crypto.randomUUID(),
  startedAt: new Date().toISOString(),
  state: "running",
  profile: structuredClone(presets[1]),
  selected: [0],
  identity: new Simulator().identity,
  calibration: { offset: 0, countsPerGram: 420, saved: true },
  notes: "motor notes",
  samples: [{ t: 20, outputs: [1000, 1000, 1000, 1000], throttle: 0 }],
});
describe("local results", () => {
  it("persists incrementally and recovers interrupted runs", async () => {
    const r = run();
    await store.saveRun(r);
    r.samples.push({
      t: 40,
      outputs: [1500, 1000, 1000, 1000],
      throttle: 50,
      current: 5,
    });
    await store.saveRun(r);
    const saved = (await store.runs()).find((x) => x.id === r.id)!;
    expect(saved.samples).toHaveLength(2);
    expect(saved.state).toBe("interrupted");
    expect(saved.calibration).toEqual(r.calibration);
    await store.deleteRun(r.id);
  });
  it("updates run notes without rewriting the saved samples", async () => {
    const r = run();
    await store.saveRun(r);
    await store.updateRunNotes(r.id, "updated motor notes");
    const saved = (await store.runs()).find((x) => x.id === r.id)!;
    expect(saved.notes).toBe("updated motor notes");
    expect(saved.samples).toHaveLength(1);
    await expect(store.updateRunNotes("missing-run", "notes")).rejects.toThrow(
      "Saved run not found",
    );
    await store.deleteRun(r.id);
  });
  it("exports units and leaves missing measurements empty", () => {
    const r = run();
    r.samples[0].current = 1.25;
    r.samples[0].rpm = [2100, 0];
    r.samples[0].reportedRpm = [2110, 0, 0, 0];
    r.samples[0].escTemperature = [42, 40];
    r.samples[0].batteryTimeMs = 12;
    r.samples[0].motorTelemetryTimeMs = 15;
    r.samples[0].hxTimeMs = 8;
    r.samples[0].escTelemetryInvalidPct = [0, 250];
    r.samples[0].escTelemetryRejected = [0, 4];
    const text = csv(r);
    expect(text).toContain("voltage_V,current_A,power_W");
    expect(text).toContain("rpm,esc_temperature_C");
    expect(text).toContain(
      "battery_time_ms,motor_telemetry_time_ms,hx_time_ms",
    );
    expect(text).toContain("esc_telemetry_invalid_pct,esc_telemetry_rejected");
    expect(text.split("\r\n")[1]).toContain(',,"1.25",');
    expect(text.split("\r\n")[1]).toContain('"2100;0","42;40"');
    expect(text.split("\r\n")[1]).toContain('"0;250","0;4"');
    expect(text.split("\r\n")[0]).toMatch(/,reported_rpm$/);
    expect(text.split("\r\n")[1]).toMatch(/,"2110;0;0;0"$/);
    expect(text).not.toContain("aligned_");
    expect(text).not.toContain("undefined");
  });
  it("names downloads from sanitized notes with safe fallbacks", () => {
    const r = run();
    expect(exportFilename(r, "csv")).toBe("motor notes.csv");
    r.notes = '  Race / 3S: "test"  ';
    expect(exportFilename(r, "json")).toBe("Race 3S test.json");
    r.notes = "CON";
    expect(exportFilename(r, "csv")).toBe("CON_.csv");
    r.notes = "   ";
    expect(exportFilename(r, "csv")).toBe("0 → 100 → 0 sweep.csv");
    r.profile.name = "";
    expect(exportFilename(r, "json")).toBe(`${r.id}.json`);
  });
  it("imports complete JSON snapshots and rejects malformed readings", () => {
    const r = run();
    r.state = "complete";
    r.samples[0].rpm = [undefined, 5000];
    r.samples[0].escTemperature = [26, undefined];
    r.samples[0].commandIssuedMs = 21;
    r.playback = {
      clock: "worker",
      commandHz: 100,
      commandCount: 1,
      maxCommandDelayMs: 1,
    };
    expect(validateRun(JSON.parse(JSON.stringify(r)))).toEqual(r);
    expect(csv(r)).toContain("playback_clock,command_hz,command_issued_ms");
    r.samples[0].voltage = NaN;
    expect(() => validateRun(r)).toThrow();
  });
});
