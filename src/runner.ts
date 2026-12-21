import type { BenchDevice, Profile, Run, Sample } from "./types";
import { duration, evaluate, validateProfile } from "./profiles";
import { store } from "./storage";
export class RunController {
  private timer?: ReturnType<typeof setTimeout>;
  private halted = false;
  private started = 0;
  private lastTelemetry = 0;
  private nextSampleAt = 0;
  private nextCommandAt = 0;
  private commandTime = 0;
  private sampling = false;
  private saveChain = Promise.resolve();
  private stopping?: Promise<void>;
  private lastSave = 0;
  private savedCount = 0;
  private throttle = 0;
  private outputs: number[] = [];
  private transmitted: number[] = [];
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
      ? Math.min(50, Math.max(10, Math.round(sampleRateHz / 5) * 5))
      : 20;
    if (
      !selected.length ||
      selected.some((i) => i < 0 || i >= device.identity.motorCount)
    )
      throw Error("Select at least one valid motor");
    this.outputs = Array(device.identity.motorCount).fill(1000);
    this.transmitted = [...this.outputs];
    this.run = {
      version: 1,
      timing: "profile-monotonic-v1",
      id: crypto.randomUUID(),
      startedAt: new Date().toISOString(),
      state: "running",
      profile: validateProfile(profile),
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
      const initial = await this.device.sample();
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

  // One clock and one queue. Always dispatch a due command before sampling.
  // Deadlines are relative to playback zero, never to the previous callback.
  private tick = (first = false) => {
    if (this.halted) return;
    const now = performance.now();
    if (first) this.started = this.lastTelemetry = this.lastSave = now;
    const elapsed = now - this.started;
    if (elapsed - this.commandTime > 250) {
      void this.stop("Motor command delivery delayed more than 250 ms");
      return;
    }
    if (now - this.lastTelemetry > 500) {
      void this.stop("Telemetry stale for more than 500 ms");
      return;
    }
    const end = duration(this.run.profile);
    if (elapsed >= end) {
      void this.stop("Profile complete", true);
      return;
    }
    if (elapsed >= this.nextCommandAt) {
      const { throttle, output } = evaluate(this.run.profile, elapsed);
      this.commandTime = elapsed;
      this.nextCommandAt = (Math.floor(elapsed / 20) + 1) * 20;
      this.throttle = throttle;
      const outputs = (this.outputs = Array.from(
        { length: this.device.identity.motorCount },
        (_, i) => (this.run.selected.includes(i) ? output : 1000),
      ));
      void this.device
        .motors(outputs)
        .then((sent) => {
          if (sent !== false && !this.halted) this.transmitted = outputs;
        })
        .catch((e) => this.stop(String(e)));
    }
    if (!this.sampling && elapsed >= this.nextSampleAt) {
      this.sampling = true;
      void this.poll(now);
    }
    const due = Math.min(
      end,
      this.nextCommandAt,
      this.sampling ? Infinity : this.nextSampleAt,
    );
    this.timer = setTimeout(
      this.tick,
      Math.ceil(due - (performance.now() - this.started)),
    );
  };

  private async poll(t: number) {
    const sampleTime = t - this.started;
    const commandTimeMs = this.commandTime;
    const sampleThrottle = this.throttle;
    const requestedOutputs = [...this.outputs];
    const outputs = [...this.transmitted];
    try {
      const measurement = await this.device.sample();
      if (this.halted) return;
      const now = performance.now();
      if (now - this.lastTelemetry > 500) {
        await this.stop("Telemetry gap exceeded 500 ms");
        return;
      }
      this.lastTelemetry = now;
      const sample: Sample = {
        ...measurement,
        t: sampleTime,
        commandTimeMs,
        throttle: sampleThrottle,
        requestedOutputs,
        outputs,
        fcOutputs: measurement.outputs.length ? measurement.outputs : undefined,
        latencyMs: now - t,
      };
      this.run.samples.push(sample);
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
    let slot = Math.floor((elapsed * this.sampleRateHz) / 1000);
    // Require a strictly future deadline even at fractional periods (30 Hz).
    do {
      this.nextSampleAt = (++slot * 1000) / this.sampleRateHz;
    } while (this.nextSampleAt <= elapsed);
    if (this.nextSampleAt < this.nextCommandAt) {
      clearTimeout(this.timer);
      this.tick();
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
    clearTimeout(this.timer);
    this.update(this.run, "Stopping outputs…");
    this.stopping = (async () => {
      let stopError = "";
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
