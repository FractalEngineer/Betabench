import type { Calibration } from "./types";
// The HX711's high-rate mode has more raw noise than 10 SPS; 150 counts RMS
// is still far below a loaded stand's signal while allowing an unloaded tare.
const CAPTURE_NOISE_FLOOR = 150;
const MAX_TARE_VARIANCE = CAPTURE_NOISE_FLOOR ** 2;
export function captureStatistics(values: number[]) {
  if (values.length < 8 || values.some((n) => !Number.isFinite(n)))
    throw Error("At least eight fresh samples are required");
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance =
    values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1);
  return { mean, variance };
}
export function tareCalibration(
  values: number[],
  current: Calibration,
): Calibration {
  const { mean, variance } = captureStatistics(values);
  if (variance > MAX_TARE_VARIANCE)
    throw Error("Load is unstable; tare was not changed");
  return { ...current, offset: Math.round(mean), saved: false };
}
export function weightCalibration(
  values: number[],
  current: Calibration,
  grams: number,
): Calibration {
  if (!Number.isFinite(grams) || grams < 0.001 || grams > 500000)
    throw Error("Known mass must be 0.001–500000 g");
  const { mean, variance } = captureStatistics(values);
  const delta = mean - current.offset;
  const limit = Math.max(CAPTURE_NOISE_FLOOR, Math.abs(delta) * 0.005);
  if (
    variance > limit ** 2 ||
    Math.abs(delta) <= Math.max(10, 10 * Math.sqrt(variance))
  )
    throw Error(
      "Unstable or insufficient load change; calibration was not changed",
    );
  return { ...current, countsPerGram: delta / grams, saved: false };
}
export function voltageScaleFromReading(
  currentScale: number,
  measured: number,
  reported: number,
) {
  if (
    !Number.isFinite(currentScale) ||
    !Number.isFinite(measured) ||
    !Number.isFinite(reported) ||
    currentScale <= 0 ||
    measured <= 0 ||
    reported <= 0
  )
    return undefined;
  const scale = Math.round((currentScale * measured) / reported);
  if (scale < 1 || scale > 255)
    throw Error("Calculated voltage scale must be between 1 and 255");
  return scale;
}
export function currentScaleFromReading(
  currentScale: number,
  measured: number,
  reported: number,
  offset = 0,
) {
  if (
    !Number.isFinite(currentScale) ||
    !Number.isFinite(measured) ||
    !Number.isFinite(reported) ||
    !Number.isFinite(offset) ||
    currentScale === 0 ||
    measured <= 0 ||
    reported <= 0
  )
    return undefined;
  // Betaflight reports (mV * 10000 / scale + offset_mA) / 1000 amps.
  const measuredMilliAmps = measured * 1000 - offset;
  const reportedMilliAmps = reported * 1000 - offset;
  if (measuredMilliAmps <= 0 || reportedMilliAmps <= 0)
    throw Error("Current is too low relative to the meter offset");
  const scale = Math.round(
    (currentScale * reportedMilliAmps) / measuredMilliAmps,
  );
  if (scale === 0 || Math.abs(scale) > 16000)
    throw Error("Calculated current scale must be between -16000 and 16000");
  return scale;
}
export const loadUnits = {
  g: { label: "g", factor: 1 },
  kg: { label: "kg", factor: 0.001 },
  N: { label: "N", factor: 0.00980665 },
  lbf: { label: "lbf", factor: 0.00220462262185 },
} as const;
export type LoadUnit = keyof typeof loadUnits;
