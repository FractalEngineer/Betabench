import { describe, expect, it } from "vitest";
import {
  EscTelemetryConditioner,
  ESC_TELEMETRY_FRAME_INVALID,
  ESC_TELEMETRY_LINK_DEGRADED,
  ESC_TELEMETRY_REJECTED_RPM,
  ESC_TELEMETRY_REJECTED_TEMPERATURE,
  type EscTelemetryReading,
} from "../src/telemetry";

function readings(
  rpm: number,
  temperature = 70,
  invalidPct = 0,
): EscTelemetryReading[] {
  return Array.from({ length: 4 }, () => ({
    rpm,
    invalidPct,
    temperature,
  }));
}

describe("ESC telemetry conditioning", () => {
  it("holds isolated RPM and temperature spikes like those in the saved logs", () => {
    const conditioner = new EscTelemetryConditioner();
    const outputs = Array(4).fill(1051);
    const first = conditioner.update(readings(1667), outputs, 0);
    const spike = conditioner.update(readings(29767, 230), outputs, 50);
    const recovered = conditioner.update(readings(1700), outputs, 100);
    expect(first.rpm).toEqual([1667, 1667, 1667, 1667]);
    expect(spike.rpm).toEqual([1667, 1667, 1667, 1667]);
    expect(spike.escTemperature).toEqual([70, 70, 70, 70]);
    expect(spike.escTelemetryRejected[0]).toBe(
      ESC_TELEMETRY_REJECTED_RPM | ESC_TELEMETRY_REJECTED_TEMPERATURE,
    );
    expect(recovered.rpm).toEqual([1700, 1700, 1700, 1700]);
    expect(recovered.escTemperature).toEqual([70, 70, 70, 70]);
    expect(recovered.escTelemetryRejected).toEqual([0, 0, 0, 0]);
  });

  it("accepts real throttle rises immediately but requires consensus while steady", () => {
    const conditioner = new EscTelemetryConditioner();
    const idle = Array(4).fill(1051);
    const running = Array(4).fill(1500);
    conditioner.update(readings(500), idle, 0);
    const step = conditioner.update(readings(18000), running, 50);
    expect(step.rpm[0]).toBe(18000);
    expect(step.escTelemetryRejected[0]).toBe(0);
    const accelerating = conditioner.update(readings(24000), running, 100);
    expect(accelerating.rpm[0]).toBe(24000);
    expect(accelerating.escTelemetryRejected[0]).toBe(0);

    const steady = new EscTelemetryConditioner();
    steady.update(readings(1500), idle, 0);
    const firstHigh = steady.update(readings(15000), idle, 50);
    const secondHigh = steady.update(readings(15300), idle, 100);
    expect(firstHigh.rpm[0]).toBe(1500);
    expect(firstHigh.escTelemetryRejected[0]).toBe(ESC_TELEMETRY_REJECTED_RPM);
    expect(secondHigh.rpm[0]).toBe(15300);
    expect(secondHigh.escTelemetryRejected[0]).toBe(0);
  });

  it("trusts Betaflight packet quality and rejects malformed records", () => {
    const conditioner = new EscTelemetryConditioner();
    const outputs = Array(4).fill(1051);
    conditioner.update(readings(1200, 70), outputs, 0);
    const degraded = conditioner.update(
      readings(29000, 250, 6000),
      outputs,
      50,
    );
    expect(degraded.rpm[0]).toBe(1200);
    expect(degraded.escTemperature[0]).toBe(70);
    expect(degraded.escTelemetryInvalidPct[0]).toBe(6000);
    expect(degraded.escTelemetryRejected[0] & ESC_TELEMETRY_LINK_DEGRADED).toBe(
      ESC_TELEMETRY_LINK_DEGRADED,
    );
    const held = conditioner.hold(4, ESC_TELEMETRY_FRAME_INVALID);
    expect(held.rpm[0]).toBe(1200);
    expect(held.escTemperature[0]).toBe(70);
    expect(held.escTelemetryRejected).toEqual([8, 8, 8, 8]);
  });

  it("treats unavailable temperatures as missing instead of zero degrees", () => {
    const conditioner = new EscTelemetryConditioner();
    const result = conditioner.update(
      readings(0, 0, 10000),
      Array(4).fill(1000),
      0,
    );
    expect(result.rpm).toEqual([undefined, undefined, undefined, undefined]);
    expect(result.escTemperature).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(result.escTelemetryRejected[0] & ESC_TELEMETRY_LINK_DEGRADED).toBe(
      ESC_TELEMETRY_LINK_DEGRADED,
    );
  });
});
