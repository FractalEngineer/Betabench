export const ESC_TELEMETRY_REJECTED_RPM = 1;
export const ESC_TELEMETRY_REJECTED_TEMPERATURE = 2;
export const ESC_TELEMETRY_LINK_DEGRADED = 4;
export const ESC_TELEMETRY_FRAME_INVALID = 8;

export type EscTelemetryReading = {
  rpm: number;
  invalidPct: number;
  temperature: number;
};
export type EscTelemetryOutput = {
  rpm: (number | undefined)[];
  escTemperature: (number | undefined)[];
  escTelemetryInvalidPct: number[];
  escTelemetryRejected: number[];
};
type MotorState = {
  rpm?: number;
  temperature?: number;
  rpmCandidate?: number;
  temperatureCandidate?: number;
  lastOutput?: number;
  lastSampleAt?: number;
  lastRiseAt?: number;
};

const MAX_RPM = 100000;
const MAX_TEMPERATURE_C = 150;
const DEGRADED_INVALID_PCT = 5000;
const RPM_RESPONSE_GRACE_MS = 400;

function closeEnough(a: number, b: number, tolerance: number) {
  return Math.abs(a - b) <= tolerance;
}

// DShot telemetry arrives as independent, cached per-motor fields. A corrupt
// frame can look like a valid RPM or temperature byte, while the firmware's
// rolling invalid-packet percentage only covers link health. This conditioner
// combines both: it holds the last good value for isolated spikes, but accepts
// repeated new values so a real sensor change is not hidden indefinitely.
export class EscTelemetryConditioner {
  private motors: MotorState[] = [];

  update(
    readings: EscTelemetryReading[],
    outputs: number[],
    nowMs: number,
  ): EscTelemetryOutput {
    const rpm: (number | undefined)[] = [];
    const escTemperature: (number | undefined)[] = [];
    const escTelemetryInvalidPct: number[] = [];
    const escTelemetryRejected: number[] = [];
    for (const [index, reading] of readings.entries()) {
      const state = (this.motors[index] ??= {});
      const output = outputs[index] ?? 1000;
      const elapsedMs =
        state.lastSampleAt === undefined
          ? 0
          : Math.max(0, nowMs - state.lastSampleAt);
      let rejected = 0;
      let invalidPct = Number.isFinite(reading.invalidPct)
        ? Math.max(0, Math.min(10000, Math.round(reading.invalidPct)))
        : 10000;
      if (
        !Number.isFinite(reading.invalidPct) ||
        reading.invalidPct < 0 ||
        reading.invalidPct > 10000
      ) {
        rejected |= ESC_TELEMETRY_FRAME_INVALID;
        invalidPct = 10000;
      }
      if (invalidPct >= DEGRADED_INVALID_PCT) {
        state.rpmCandidate = undefined;
        state.temperatureCandidate = undefined;
        rejected |=
          ESC_TELEMETRY_LINK_DEGRADED |
          ESC_TELEMETRY_REJECTED_RPM |
          ESC_TELEMETRY_REJECTED_TEMPERATURE;
      } else {
        const outputDelta = output - (state.lastOutput ?? output);
        if (outputDelta > 5) state.lastRiseAt = nowMs;
        else if (outputDelta < -5) state.lastRiseAt = undefined;
        const commandRise =
          state.lastRiseAt !== undefined &&
          nowMs - state.lastRiseAt <= RPM_RESPONSE_GRACE_MS;
        const nextRpm = reading.rpm;
        if (!Number.isInteger(nextRpm) || nextRpm < 0 || nextRpm > MAX_RPM) {
          rejected |= ESC_TELEMETRY_REJECTED_RPM;
        } else if (state.rpm === undefined) {
          state.rpm = nextRpm;
          state.rpmCandidate = undefined;
        } else {
          const allowance =
            Math.max(4000, state.rpm * 3 + 3000) +
            Math.max(0, elapsedMs - 100) * 25;
          const implausibleRise =
            nextRpm > state.rpm &&
            !commandRise &&
            nextRpm - state.rpm > allowance;
          if (!implausibleRise) {
            state.rpm = nextRpm;
            state.rpmCandidate = undefined;
          } else if (
            state.rpmCandidate !== undefined &&
            closeEnough(
              nextRpm,
              state.rpmCandidate,
              Math.max(2000, state.rpmCandidate * 0.25),
            )
          ) {
            state.rpm = nextRpm;
            state.rpmCandidate = undefined;
          } else {
            state.rpmCandidate = nextRpm;
            rejected |= ESC_TELEMETRY_REJECTED_RPM;
          }
        }

        const nextTemperature = reading.temperature;
        if (
          !Number.isInteger(nextTemperature) ||
          nextTemperature <= 0 ||
          nextTemperature > MAX_TEMPERATURE_C
        ) {
          rejected |= ESC_TELEMETRY_REJECTED_TEMPERATURE;
        } else if (state.temperature === undefined) {
          state.temperature = nextTemperature;
          state.temperatureCandidate = undefined;
        } else {
          const maxChange = 3 + Math.min(30, elapsedMs * 0.05);
          if (
            closeEnough(nextTemperature, state.temperature, maxChange) ||
            (state.temperatureCandidate !== undefined &&
              closeEnough(nextTemperature, state.temperatureCandidate, 2))
          ) {
            state.temperature = nextTemperature;
            state.temperatureCandidate = undefined;
          } else {
            state.temperatureCandidate = nextTemperature;
            rejected |= ESC_TELEMETRY_REJECTED_TEMPERATURE;
          }
        }
      }
      state.lastOutput = output;
      state.lastSampleAt = nowMs;
      rpm.push(state.rpm);
      escTemperature.push(state.temperature);
      escTelemetryInvalidPct.push(invalidPct);
      escTelemetryRejected.push(rejected);
    }
    return {
      rpm,
      escTemperature,
      escTelemetryInvalidPct,
      escTelemetryRejected,
    };
  }

  hold(motorCount: number, flags: number): EscTelemetryOutput {
    const motors = Array.from({ length: motorCount }, (_, index) => {
      const state = this.motors[index];
      return {
        rpm: state?.rpm,
        escTemperature: state?.temperature,
        escTelemetryInvalidPct: 10000,
        escTelemetryRejected: flags,
      };
    });
    return {
      rpm: motors.map((motor) => motor.rpm),
      escTemperature: motors.map((motor) => motor.escTemperature),
      escTelemetryInvalidPct: motors.map(
        (motor) => motor.escTelemetryInvalidPct,
      ),
      escTelemetryRejected: motors.map((motor) => motor.escTelemetryRejected),
    };
  }
}
