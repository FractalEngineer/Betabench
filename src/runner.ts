import type { BenchDevice, Profile, Run, Sample } from "./types";
import { duration, validateProfile } from "./profiles";
import { store } from "./storage";
import {
  achievedSampleRateHz,
  DEFAULT_LOG_HZ,
  DEV_MAX_LOG_HZ,
  MIN_LOG_HZ,
  MAX_LOG_HZ,
  MAX_TELEMETRY_BATCHES,
  RECORDING_ESC_HZ,
  LOG_STEP_HZ,
} from "./timing";
import {
  PlaybackClock,
  COMMAND_HZ,
  COMMAND_PERIOD,
  type ClockRequest,
  type Command,
  type Tick,
} from "./playback";
function telemetryDepth(rate: number) {
  if (rate >= 90) return MAX_TELEMETRY_BATCHES;
  if (rate > MAX_LOG_HZ) return 3;
  return rate >= 40 ? 2 : 1;
}

function startPlayback(
  profile: Profile,
  rate: number,
  depth: number,
  begin: () => void,
  onTick: (tick: Tick) => void,
  onError: (reason: string) => void,
) {
  const request: ClockRequest = { type: "start", profile, rate, depth };
  if (typeof window === "undefined") {
    // Non-browser test harness uses the identical clock with virtual timers.
    const clock = new PlaybackClock(onTick);
    queueMicrotask(() => {
      begin();
      clock.receive(request);
    });
    return clock;
  }
  const worker = new Worker(new URL("./playback.worker.ts", import.meta.url), {
    type: "module",
  });
  worker.onmessage = (e: MessageEvent<Tick | "ready">) => {
    if (e.data === "ready") {
      begin();
      worker.postMessage(request);
    } else onTick(e.data);
  };
  worker.onerror = () => onError("Playback worker failed");
  worker.onmessageerror = () => onError("Playback worker communication failed");
  return {
    receive: (message: ClockRequest) => worker.postMessage(message),
    stop: () => worker.terminate(),
  };
}

const DELIVERY_ERROR = "Motor command delivery delayed more than 250 ms";
const SCHEDULE_EPSILON_MS = 1e-6;
type CommandState = {
  timeMs: number;
  throttle: number;
  requestedOutputs: number[];
  issuedMs: number;
  delivery: Promise<number[] | undefined>;
};
export class RunController {
  private timer?: ReturnType<typeof setTimeout>;
  private halted = false;
  private draining = false;
  private drainError?: string;
  private clock?: ReturnType<typeof startPlayback>;
  private lastCommand = 0;
  private started?: number;
  private lastTelemetry = 0;
  private commandTime = 0;
  private lastMotorSlot = -1;

  private saveChain = Promise.resolve();
  private stopping?: Promise<void>;
  private lastSave = 0;
  private savedCount = 0;
  private throttle = 0;
  private outputs: number[] = [];
  private transmitted: number[] = [];
  private pendingCommands = new Set<number>();
  private pendingSamples = new Set<number>();
  private commands: CommandState[] = [];
  readonly run: Run;
  constructor(
    private device: BenchDevice,
    profile: Profile,
    selected: number[],
    notes: string,
    private update: (r: Run, status: string) => void,
    private sampleRateHz = DEFAULT_LOG_HZ,
  ) {
    this.sampleRateHz = Number.isFinite(sampleRateHz)
      ? Math.min(
          DEV_MAX_LOG_HZ,
          Math.max(
            MIN_LOG_HZ,
            Math.round(sampleRateHz / LOG_STEP_HZ) * LOG_STEP_HZ,
          ),
        )
      : DEFAULT_LOG_HZ;
    if (
      !selected.length ||
      selected.some(
        (i) => !Number.isInteger(i) || i < 0 || i >= device.identity.motorCount,
      )
    )
      throw Error("Select at least one valid motor");
    const validatedProfile = validateProfile(profile);
    this.pendingCommands = new Set(
      validatedProfile.points.map((point) => point.timeMs),
    );
    this.pendingCommands.delete(duration(validatedProfile));
    this.pendingSamples = new Set(this.pendingCommands);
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
      playback: {
        clock: "worker",
        commandHz: COMMAND_HZ,
        commandCount: 0,
        maxCommandDelayMs: 0,
        sampleDepth: device.pipelinedSamples
          ? telemetryDepth(this.sampleRateHz)
          : 1,
      },
      meterSettings: structuredClone(device.meterSettings),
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
      const { sourceTimeMs: _initialSourceTimeMs, ...initial } =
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
      this.timer = setTimeout(
        () => void this.stop("Playback worker startup timed out"),
        3000,
      );
      this.clock = startPlayback(
        this.run.profile,
        this.sampleRateHz,
        this.run.playback!.sampleDepth!,
        () => {
          if (this.halted) return;
          // Anchor the page immediately before releasing a warmed worker.
          // Converting worker timeOrigin to the page clock can be off by
          // over 100 ms on a long-lived Chrome tab, including at Stop.
          this.started =
            this.lastCommand =
            this.lastTelemetry =
            this.lastSave =
              performance.now();
          this.run.startedAt = new Date().toISOString();
          this.checkDeadline();
        },
        this.tick,
        (reason) => void this.stop(reason),
      );
    } catch (e) {
      await this.stop(String(e));
    }
  }

  private dispatchCommand(
    { timeMs, throttle, output }: Command,
    issuedMs: number,
  ) {
    this.commandTime = timeMs;
    this.throttle = throttle;
    const outputs = (this.outputs = Array.from(
      { length: this.device.identity.motorCount },
      (_, i) => (this.run.selected.includes(i) ? output : 1000),
    ));
    const requestedOutputs = [...outputs];
    const delivery = this.device.motors(outputs).then(
      (sent) => {
        if (this.halted) return undefined;
        if (sent === false) {
          void this.stop("Motor command was not delivered");
          return undefined;
        }
        this.pendingCommands.delete(timeMs);
        const playback = this.run.playback!;
        playback.commandCount++;
        playback.maxCommandDelayMs = Math.max(
          playback.maxCommandDelayMs,
          issuedMs - timeMs,
        );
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
      issuedMs,
    });
    return delivery;
  }
  private commandAt(timeMs: number) {
    for (let i = this.commands.length - 1; i >= 0; i--)
      if (this.commands[i].timeMs <= timeMs + SCHEDULE_EPSILON_MS)
        return this.commands[i];
  }
  // Enforce these deadlines independently of worker messages and serial reads.
  private checkDeadline = () => {
    if (this.halted || this.started === undefined) return false;
    const now = performance.now();
    const remaining = duration(this.run.profile) - (now - this.started);
    if (now - this.lastCommand > 250) void this.stop(DELIVERY_ERROR);
    else if (now - this.lastTelemetry > 500)
      void this.stop("Telemetry stale for more than 500 ms");
    else if (remaining <= 0) {
      const missed =
        this.pendingCommands.size > 0 || this.pendingSamples.size > 0;
      void this.stop(
        missed ? "Missed profile boundary" : "Profile complete",
        !missed,
      );
    } else {
      clearTimeout(this.timer);
      this.timer = setTimeout(
        this.checkDeadline,
        Math.ceil(
          Math.min(
            remaining,
            251 - (now - this.lastCommand),
            501 - (now - this.lastTelemetry),
          ),
        ),
      );
      return true;
    }
    return false;
  };

  private tick = ({ command, sampleAt }: Tick) => {
    if (this.halted || this.started === undefined) return;
    if (!this.checkDeadline()) return;
    const elapsed = performance.now() - this.started;
    if (
      command?.boundary &&
      this.run.profile.points.some(
        (p) => p.timeMs > command.timeMs && p.timeMs <= elapsed,
      )
    ) {
      void this.stop("Missed profile boundary");
      return;
    }
    // A queued message can become obsolete while the page renders. The worker
    // will advance to the current grid slot when we return its credit.
    if (
      command &&
      !command.boundary &&
      elapsed - command.timeMs >= COMMAND_PERIOD
    ) {
      // A command can expire before the log slot does. Pair that sample with
      // the last command actually sent, preserving its acquisition delay.
      if (sampleAt !== undefined) {
        if (
          this.pendingSamples.has(sampleAt) ||
          elapsed - sampleAt <
            (this.device.pipelinedSamples ? 1000 : 500) / this.sampleRateHz
        ) {
          void this.poll(sampleAt);
        } else this.clock!.receive({ type: "sampled" });
      }
      this.clock!.receive({ type: "ready" });
      return;
    }
    if (command) this.lastCommand = performance.now();
    const delivery = command
      ? this.dispatchCommand(command, elapsed)
      : undefined;
    if (sampleAt !== undefined) void this.poll(sampleAt);
    void Promise.resolve(delivery).then(() => {
      if (!this.halted) this.clock!.receive({ type: "ready" });
    });
  };

  private async poll(sampleTime: number) {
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
      // FlightController.motors submits the frame synchronously. The same
      // serial writer orders the following batch behind it. Waiting here for
      // the motor ACK would cost an extra Windows USB packet interval.
      if (!this.device.pipelinedSamples) await delivery;
      if (!this.checkDeadline()) return;
      const sampleRequestedMs = performance.now() - this.started!;
      // One ESC poll per 20 ms profile slot, independent of USB jitter.
      // A slow logger polls every row. Missed slots never queue catch-up reads.
      const motorSlot = Math.floor(
        ((sampleTime + SCHEDULE_EPSILON_MS) * RECORDING_ESC_HZ) / 1000,
      );
      const motorPoll = motorSlot > this.lastMotorSlot;
      this.lastMotorSlot = motorSlot;
      const rawMeasurement = await this.device.sample(motorPoll);
      const now = performance.now();
      const delivered = await delivery;
      if (this.halted && !this.draining) return;
      if (this.draining && command && !delivered) return;
      if (sampleTime <= (this.run.samples.at(-1)?.t ?? -Infinity))
        throw Error("Out-of-order telemetry sample");
      const outputs = delivered ? [...delivered] : [...this.transmitted];
      const { sourceTimeMs, ...measurement } = rawMeasurement;
      if (now - this.lastTelemetry > 500) {
        await this.stop("Telemetry gap exceeded 500 ms");
        return;
      }
      this.lastTelemetry = now;
      const acquiredTimeMs = now - this.started!;
      if (!this.halted && acquiredTimeMs >= duration(this.run.profile)) {
        this.checkDeadline();
        if (!this.draining) return;
      }
      const latencyMs = acquiredTimeMs - sampleTime;
      const sourceTime = (at: number | undefined) =>
        at === undefined ? undefined : Math.max(0, at - this.started!);
      let hxTimeMs = sourceTime(sourceTimeMs?.hx);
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
        sampleRequestedMs,
        acquiredTimeMs,
        batteryTimeMs: sourceTime(sourceTimeMs?.battery),
        motorTelemetryTimeMs: sourceTime(sourceTimeMs?.motorTelemetry),
        hxTimeMs,
        commandTimeMs,
        commandIssuedMs: command?.issuedMs,
        throttle: sampleThrottle,
        requestedOutputs,
        outputs,
        fcOutputs: measurement.outputs.length ? measurement.outputs : undefined,
        latencyMs,
      };
      this.pendingSamples.delete(sampleTime);
      if (this.draining) this.run.samples.push(sample);
      else this.record(sample);
    } catch (e) {
      if (this.draining) this.drainError = String(e);
      if (!this.halted) await this.stop(String(e));
      return;
    }
    if (this.halted) return;
    this.clock!.receive({ type: "sampled" });
  }
  private record(sample: Sample) {
    this.run.samples.push(sample);
    this.run.achievedSampleRateHz = achievedSampleRateHz(this.run.samples);
    this.update(this.run, "Running");
    const now = performance.now();
    if (now - this.lastSave >= 250) {
      this.lastSave = now;
      this.persist();
    }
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
    // Stop is sent immediately. Only a normal finish can retain replies to
    // already-issued reads while the FIFO stop readback is in progress.
    this.draining = complete && !!this.device.pipelinedSamples;
    this.clock?.stop();
    clearTimeout(this.timer);
    this.update(this.run, "Stopping outputs…");
    this.stopping = (async () => {
      let stopError = "";
      try {
        await this.device.stop();
      } catch (e) {
        stopError = `; stop could not be delivered: ${e}`;
      }
      this.draining = false;
      const achieved = achievedSampleRateHz(this.run.samples);
      if (achieved !== undefined) this.run.achievedSampleRateHz = achieved;
      if (this.drainError) {
        complete = false;
        reason = this.drainError;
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
