import type { CliTransport } from "./cli";

export type ProfilePoint = {
  id: string;
  timeMs: number;
  throttle: number;
  minimum?: boolean;
};
export type Profile = {
  version: 2;
  id: string;
  name: string;
  description: string;
  points: ProfilePoint[];
};
export type Calibration = {
  offset: number;
  countsPerGram: number;
  saved: boolean;
};
export type VoltageMeterSettings = {
  id: number;
  scale: number;
  divider: number;
  multiplier: number;
};
export type CurrentMeterSettings = {
  id: number;
  source: "adc" | "virtual";
  scale: number;
  offset: number;
};
export type MeterSettings = {
  voltage?: VoltageMeterSettings;
  current?: CurrentMeterSettings;
};
export type Identity = {
  build?: string;
  uid?: string;
  name: string;
  version: string;
  api: string;
  motorCount: number;
  motorPoleCount?: number;
  motorTelemetrySupported?: boolean;
  hx711: boolean;
  simulated: boolean;
  usbMotorKill: boolean;
  voltageSource: number;
  currentSource: number;
};
export type Sample = {
  t: number;
  acquiredTimeMs?: number;
  batteryTimeMs?: number;
  cellCount?: number;
  batteryState?: number;
  reportedCurrent?: number;
  sampleRequestedMs?: number;
  commandIssuedMs?: number;
  motorTelemetryTimeMs?: number;
  hxTimeMs?: number;
  fcTime?: number;
  voltage?: number;
  current?: number;
  power?: number;
  reportedRpm?: number[];
  rpm?: (number | undefined)[];
  escTemperature?: (number | undefined)[];
  escTelemetryInvalidPct?: number[];
  escTelemetryRejected?: number[];
  thrustG?: number;
  raw?: number;
  hxSequence?: number;
  hxAgeMs?: number;
  hxValid?: boolean;
  hxStatus?: number;
  calibration?: Calibration;
  outputs: number[];
  requestedOutputs?: number[];
  fcOutputs?: number[];
  throttle: number;
  latencyMs?: number;
  commandTimeMs?: number;
};
export type SourceTimeMs = {
  battery?: number;
  motorTelemetry?: number;
  hx?: number;
};
export type SampleMeasurement = Omit<Sample, "t" | "throttle"> & {
  // Absolute performance.now() clock, converted once relative to run start.
  sourceTimeMs?: SourceTimeMs;
};
export type Run = {
  timing?: "profile-monotonic-v1" | "profile-synchronous-v1";
  version: 1;
  id: string;
  startedAt: string;
  endedAt?: string;
  state: "running" | "complete" | "aborted" | "interrupted";
  reason?: string;
  profile: Profile;
  selected: number[];
  sampleRateHz?: number;
  achievedSampleRateHz?: number;
  playback?: {
    clock: "worker";
    commandHz: number;
    commandCount: number;
    maxCommandDelayMs: number;
    sampleDepth?: number;
  };
  meterSettings?: MeterSettings;
  identity: Identity;
  calibration?: Calibration;
  notes: string;
  samples: Sample[];
};
export interface BenchDevice {
  readonly pipelinedSamples?: boolean;
  identity: Identity;
  calibration?: Calibration;
  meterSettings?: MeterSettings;
  begin(): Promise<void>;
  motors(values: number[]): Promise<boolean | void>;
  motorDirection(index: number, reversed: boolean): Promise<void>;
  stop(): Promise<void>;
  reboot?(): Promise<void>;
  transport?: CliTransport;
  sample(pollMotorTelemetry?: boolean): Promise<SampleMeasurement>;
  tare(): Promise<void>;
  calibrate(grams: number): Promise<void>;
  saveCalibration(): Promise<void>;
  setVoltageScale(scale: number): Promise<void>;
  setCurrentScale(scale: number): Promise<void>;
  close(): Promise<void>;
}
