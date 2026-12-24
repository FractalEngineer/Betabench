import type { BenchDevice, Profile, Run, Sample } from "./types";
import { duration, evaluate, validateProfile } from "./profiles";
import { store } from "./storage";
import { achievedSampleRateHz } from "./timing";
const COMMAND_INTERVAL_MS = 20;
const MIN_LOG_RATE_HZ = 10;
const MAX_LOG_RATE_HZ = 50;
const SCHEDULE_EPSILON_MS = 1e-6;
type CommandState = {
  timeMs: number;
  throttle: number;
  requestedOutputs: number[];
  delivery: Promise<number[] | undefined>;
};
export class RunController {
  private timer?: ReturnType<typeof setTimeout>;
  private halted = false;
  private started = 0;
  private lastTelemetry = 0;
  private commandTime = 0;
  private sampling = false;
  private saveChain = Promise.resolve();
  private stopping?: Promise<void>;
  private lastSave = 0;
  private savedCount = 0;
  private throttle = 0;
  private outputs: number[] = [];
  private transmitted: number[] = [];
  private boundaries: number[] = [];
  private nextBoundaryCommand = 0;
  private nextBoundarySample = 0;
  private nextGridCommandAt = 0;
  private nextGridSampleSlot = 0;
  private commands: CommandState[] = [];
  readonly run: Run;
  constructor(
    private device: BenchDevice,
    profile: Profile,
    selected: number[],
    notes: string,
    private update: (r: Run, status: string) => void,
    private sampleRateHz = 20,
  ) {
    this.sampleRateHz = Number.isFinite(sampleRateHz)
      ? Math.min(
          MAX_LOG_RATE_HZ,
          Math.max(MIN_LOG_RATE_HZ, Math.round(sampleRateHz / 5) * 5),
        )
      : 20;
    if (
      !selected.length ||
      selected.some((i) => i < 0 || i >= device.identity.motorCount)
    )
      throw Error("Select at least one valid motor");
    const validatedProfile = validateProfile(profile);
    this.boundaries = [
      ...new Set(validatedProfile.points.map((point) => point.timeMs)),
    ].filter((timeMs) => timeMs < duration(validatedProfile));
    this.outputs = Array(device.identity.motorCount).fill(1000);
    this.transmitted = [...this.outputs];
    this.run = {
      version: 1,
      timing: "profile-synchronous-v1",
      id: crypto.randomUUID(),
      startedAt: new Date().toISOString(),
      state: "running",
      profile: validatedProfile,
      selected: [...selected],
      sampleRateHz: this.sampleRateHz,
      identity: { ...device.identity },
      calibration: device.calibration ? { ...device.calibration } : undefined,
      notes,
      samples: [],
    };
  }
  async start() {
    try {
      await store.saveRun(this.run);
      for (let i = 3; i > 0; i--) {
        if (this.halted) return;
        this.update(this.run, `Starting in ${i}…`);
        await new Promise((r) => setTimeout(r, 1000));
      }
      if (this.halted) return;
      await this.device.begin();
      if (this.halted) {
        await this.device.stop();
        return;
      }
      this.throttle = 0;
      this.outputs = Array(this.device.identity.motorCount).fill(1000);
      this.transmitted = [...this.outputs];
      const initialMeasurement = await this.device.sample();
      const { sourceAgeMs: _initialSourceAgeMs, ...initial } =
        initialMeasurement;
      if (this.halted) {
        await this.device.stop();
        return;
      }
      this.update(
        {
          ...this.run,
          samples: [
            {
              ...initial,
              t: 0,
              throttle: 0,
              requestedOutputs: [...this.outputs],
              outputs: [...this.transmitted],
              fcOutputs: initial.outputs.length ? initial.outputs : undefined,
            },
          ],
        },
        "Running",
      );
      // Warm the chart with a preview only. Preflight is outside playback.
      await new Promise<void>((resolve) => {
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        } else setTimeout(resolve, 0);
      });
      if (this.halted) {
        await this.device.stop();
        return;
      }
      this.run.startedAt = new Date().toISOString();
      this.tick(true);
    } catch (e) {
      await this.stop(String(e));
    }
  }

  private boundaryTime(index: number) {
    return this.boundaries[index] ?? Infinity;
  }
  private nextCommandTime() {
    return Math.min(
      this.nextGridCommandAt,
      this.boundaryTime(this.nextBoundaryCommand),
    );
  }
  private nextGridSampleAt() {
    return (this.nextGridSampleSlot * 1000) / this.sampleRateHz;
  }
  private nextSampleTime() {
    return Math.min(
      this.nextGridSampleAt(),
      this.boundaryTime(this.nextBoundarySample),
    );
  }
  private consumeCommand(scheduledAt: number) {
    if (Math.abs(this.nextGridCommandAt - scheduledAt) <= SCHEDULE_EPSILON_MS)
      this.nextGridCommandAt += COMMAND_INTERVAL_MS;
    const boundary = this.boundaryTime(this.nextBoundaryCommand);
    if (Math.abs(boundary - scheduledAt) <= SCHEDULE_EPSILON_MS)
      this.nextBoundaryCommand++;
  }
  private consumeSample(scheduledAt: number) {
    if (Math.abs(this.nextGridSampleAt() - scheduledAt) <= SCHEDULE_EPSILON_MS)
      this.nextGridSampleSlot++;
    const boundary = this.boundaryTime(this.nextBoundarySample);
    if (Math.abs(boundary - scheduledAt) <= SCHEDULE_EPSILON_MS)
      this.nextBoundarySample++;
  }
  // A slow callback must not create a burst of stale commands or samples.
  // Regular grid slots are skipped, but profile boundaries remain required.
  private skipMissedGridCommands(elapsed: number) {
    const boundary = this.boundaryTime(this.nextBoundaryCommand);
    while (this.nextGridCommandAt <= elapsed + SCHEDULE_EPSILON_MS) {
      if (
        boundary <= elapsed + SCHEDULE_EPSILON_MS &&
        boundary <= this.nextGridCommandAt + SCHEDULE_EPSILON_MS
      )
        break;
      this.nextGridCommandAt += COMMAND_INTERVAL_MS;
    }
  }
  private skipMissedGridSamples(elapsed: number, graceMs = 0) {
    const boundary = this.boundaryTime(this.nextBoundarySample);
    while (this.nextGridSampleAt() + graceMs <= elapsed + SCHEDULE_EPSILON_MS) {
      if (
        boundary <= elapsed + SCHEDULE_EPSILON_MS &&
        boundary <= this.nextGridSampleAt() + SCHEDULE_EPSILON_MS
      )
        break;
      this.nextGridSampleSlot++;
    }
  }
  private dispatchCommand(timeMs: number) {
    const { throttle, output } = evaluate(this.run.profile, timeMs);
    this.commandTime = timeMs;
    this.throttle = throttle;
    const outputs = (this.outputs = Array.from(
      { length: this.device.identity.motorCount },
      (_, i) => (this.run.selected.includes(i) ? output : 1000),
    ));
    const requestedOutputs = [...outputs];
    const delivery = this.device.motors(outputs).then(
      (sent) => {
        if (this.halted || sent === false) return undefined;
        this.transmitted = [...outputs];
        return [...outputs];
      },
      (e) => {
        if (!this.halted) void this.stop(String(e));
        return undefined;
      },
    );
    this.commands.push({
      timeMs,
      throttle,
      requestedOutputs,
      delivery,
    });
  }
  private commandAt(timeMs: number) {
    for (let i = this.commands.length - 1; i >= 0; i--)
      if (this.commands[i].timeMs <= timeMs + SCHEDULE_EPSILON_MS)
        return this.commands[i];
  }
  private armTimer() {
    if (this.halted) return;
    clearTimeout(this.timer);
    const elapsed = performance.now() - this.started;
    const end = duration(this.run.profile);
    // A required sample may still be finishing at the profile endpoint.
    // Its completion re-arms the timer and completes the run.
    if (this.sampling && elapsed >= end) return;
    const sampleAt = this.sampling ? Infinity : this.nextSampleTime();
    const due = Math.min(end, this.nextCommandTime(), sampleAt);
    this.timer = setTimeout(this.tick, Math.max(0, Math.ceil(due - elapsed)));
  }

  // Motor commands, steady-rate logs and profile boundaries share one
  // monotonic logical clock. A profile point always gets its own command and
  // sample at the exact point time, even when the regular log grid misses it.
  private tick = (first = false) => {
    if (this.halted) return;
    const now = performance.now();
    if (first) {
      this.started = this.lastTelemetry = this.lastSave = now;
      this.nextGridCommandAt = 0;
      this.nextGridSampleSlot = 0;
      this.nextBoundaryCommand = 0;
      this.nextBoundarySample = 0;
      this.commands = [];
    }
    const elapsed = now - this.started;
    const commandAt = this.nextCommandTime();
    const end = duration(this.run.profile);
    if (elapsed < end && elapsed - commandAt > 250) {
      void this.stop("Motor command delivery delayed more than 250 ms");
      return;
    }
    if (now - this.lastTelemetry > 500) {
      void this.stop("Telemetry stale for more than 500 ms");
      return;
    }
    if (elapsed >= end) {
      this.skipMissedGridSamples(elapsed);
      if (this.sampling) return;
      const boundaryAt = this.boundaryTime(this.nextBoundarySample);
      if (boundaryAt < end) {
        this.consumeSample(boundaryAt);
        this.sampling = true;
        void this.poll(boundaryAt);
        return;
      }
      void this.stop("Profile complete", true);
      return;
    }
    if (elapsed + SCHEDULE_EPSILON_MS >= commandAt) {
      this.dispatchCommand(commandAt);
      this.consumeCommand(commandAt);
      this.skipMissedGridCommands(elapsed);
    }
    if (!this.sampling) {
      const sampleAt = this.nextSampleTime();
      if (elapsed + SCHEDULE_EPSILON_MS < sampleAt) {
        this.armTimer();
        return;
      }
      this.consumeSample(sampleAt);
      this.sampling = true;
      void this.poll(sampleAt);
    }
    this.armTimer();
  };

  private async poll(sampleTime: number) {
    const scheduledAt = this.started + sampleTime;
    const command = this.commandAt(sampleTime);
    const commandTimeMs = command?.timeMs ?? this.commandTime;
    const sampleThrottle = command?.throttle ?? this.throttle;
    const requestedOutputs = [...(command?.requestedOutputs ?? this.outputs)];
    const delivery = command?.delivery;
    if (this.commands.length > 1)
      this.commands = this.commands.filter(
        (entry) =>
          entry === command || entry.timeMs >= sampleTime - SCHEDULE_EPSILON_MS,
      );
    try {
      const delivered = delivery ? await delivery : undefined;
      if (this.halted) return;
      const outputs = delivered ? [...delivered] : [...this.transmitted];
      const rawMeasurement = await this.device.sample();
      if (this.halted) return;
      const { sourceAgeMs, ...measurement } = rawMeasurement;
      const now = performance.now();
      if (now - this.lastTelemetry > 500) {
        await this.stop("Telemetry gap exceeded 500 ms");
        return;
      }
      this.lastTelemetry = now;
      const acquiredTimeMs = now - this.started;
      const latencyMs = acquiredTimeMs - sampleTime;
      const sourceTime = (ageMs: number | undefined) =>
        ageMs === undefined ? undefined : Math.max(0, acquiredTimeMs - ageMs);
      let hxTimeMs = sourceTime(sourceAgeMs?.hx);
      const previous = this.run.samples.at(-1);
      if (
        hxTimeMs !== undefined &&
        measurement.hxSequence !== undefined &&
        previous?.hxSequence === measurement.hxSequence &&
        previous.hxTimeMs !== undefined
      )
        hxTimeMs = previous.hxTimeMs;
      const sample: Sample = {
        ...measurement,
        t: sampleTime,
        acquiredTimeMs,
        batteryTimeMs: sourceTime(sourceAgeMs?.battery),
        motorTelemetryTimeMs: sourceTime(sourceAgeMs?.motorTelemetry),
        hxTimeMs,
        commandTimeMs,
        throttle: sampleThrottle,
        requestedOutputs,
        outputs,
        fcOutputs: measurement.outputs.length ? measurement.outputs : undefined,
        latencyMs,
      };
      this.run.samples.push(sample);
      const achieved = achievedSampleRateHz(this.run.samples);
      if (achieved !== undefined) this.run.achievedSampleRateHz = achieved;
      this.update(this.run, "Running");
      if (now - this.lastSave >= 250) {
        this.lastSave = now;
        this.persist();
      }
    } catch (e) {
      if (!this.halted) await this.stop(String(e));
      return;
    }
    if (this.halted) return;
    this.sampling = false;
    const elapsed = performance.now() - this.started;
    // A small overrun keeps its slot and starts immediately, charged to
    // latencyMs, instead of waiting a whole period for the next grid slot.
    this.skipMissedGridSamples(elapsed, 500 / this.sampleRateHz);
    this.armTimer();
  }
  private persist() {
    const start = this.savedCount;
    const samples = structuredClone(this.run.samples.slice(start));
    const metadata = structuredClone({ ...this.run, samples: [] });
    this.savedCount = this.run.samples.length;
    this.saveChain = this.saveChain.then(() =>
      store.appendRun(metadata, samples, start),
    );
    void this.saveChain.catch(() => this.stop("Result storage failed"));
  }
  stop(reason: string, complete = false): Promise<void> {
    if (this.stopping) return this.stopping;
    this.halted = true;
    clearTimeout(this.timer);
    this.update(this.run, "Stopping outputs…");
    this.stopping = (async () => {
      let stopError = "";
      const achieved = achievedSampleRateHz(this.run.samples);
      if (achieved !== undefined) this.run.achievedSampleRateHz = achieved;
      try {
        await this.device.stop();
      } catch (e) {
        stopError = `; stop could not be delivered: ${e}`;
      }
      this.run.endedAt = new Date().toISOString();
      this.run.state = complete && !stopError ? "complete" : "aborted";
      this.run.reason = reason + stopError;
      let message = this.run.reason;
      try {
        await this.saveChain.catch(() => {});
        await store.saveRun(this.run);
      } catch {
        message += "; storage failed — export this session now";
      }
      this.update(this.run, message);
    })();
    return this.stopping;
  }
}
