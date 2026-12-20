import type { BenchDevice, Profile, Run, Sample } from "./types";
import { validateProfile } from "./profiles";
import { store } from "./storage";
export class RunController {
  private worker?: Worker;
  private halted = false;
  private started = 0;
  private lastTelemetry = 0;
  private nextSampleAt = 0;
  private guard?: ReturnType<typeof setInterval>;
  private startGuard?: ReturnType<typeof setTimeout>;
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
      this.run.samples.push({
        ...initial,
        t: 0,
        throttle: 0,
        requestedOutputs: [...this.outputs],
        outputs: [...this.transmitted],
        fcOutputs: initial.outputs.length ? initial.outputs : undefined,
      });
      this.update(this.run, "Running");
      // Commit the first run frame before the motor-command worker exists so
      // its heavier chart render cannot delay the 250 ms delivery watchdog.
      await new Promise<void>((resolve) => {
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        } else setTimeout(resolve, 0);
      });
      if (this.halted) {
        await this.device.stop();
        return;
      }
      this.worker = new Worker(new URL("./runner.worker.ts", import.meta.url), {
        type: "module",
      });
      this.worker.onmessage = (event) => {
        if (this.halted) return;
        const m = event.data;
        if (m.type === "started") {
          this.started = m.time - performance.timeOrigin;
          const now = performance.now();
          this.lastTelemetry = now;
          this.lastSave = now;
          this.run.startedAt = new Date().toISOString();
          clearTimeout(this.startGuard);
          this.guard = setInterval(() => {
            if (performance.now() - this.lastTelemetry > 500)
              void this.stop("Telemetry stale for more than 500 ms");
          }, 50);
          const period = 1000 / this.sampleRateHz;
          this.nextSampleAt = this.started + period;
          while (this.nextSampleAt <= now) this.nextSampleAt += period;
          setTimeout(() => {
            if (!this.halted) void this.poll();
          }, this.nextSampleAt - now);
          return;
        }
        if (m.type === "complete") {
          void this.stop("Profile complete", true);
          return;
        }
        if (m.type === "error") {
          void this.stop(m.reason);
          return;
        }
        if (performance.timeOrigin + performance.now() - m.time > 250) {
          void this.stop("Motor command delivery delayed more than 250 ms");
          return;
        }
        this.throttle = m.throttle;
        this.outputs = Array.from(
          { length: this.device.identity.motorCount },
          (_, i) => (this.run.selected.includes(i) ? m.output : 1000),
        );
        const outputs = this.outputs;
        void this.device
          .motors(outputs)
          .then((sent) => {
            if (sent !== false && !this.halted) this.transmitted = outputs;
          })
          .catch((e) => this.stop(String(e)));
      };
      this.worker.onerror = () => void this.stop("Throttle worker failed");
      this.worker.postMessage({ profile: this.run.profile });
      this.startGuard = setTimeout(
        () => void this.stop("Throttle worker did not start"),
        2000,
      );
    } catch (e) {
      await this.stop(String(e));
    }
  }
  private async poll() {
    const period = 1000 / this.sampleRateHz;
    while (!this.halted) {
      const wait = this.nextSampleAt - performance.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      if (this.halted) return;
      const t = performance.now();
      const sampleTime = Math.max(0, t - this.started);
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
          throttle: sampleThrottle,
          requestedOutputs,
          outputs,
          fcOutputs: measurement.outputs.length
            ? measurement.outputs
            : undefined,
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
      this.nextSampleAt += period;
      const after = performance.now();
      while (this.nextSampleAt <= after) this.nextSampleAt += period;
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
    this.worker?.terminate();
    clearInterval(this.guard);
    clearTimeout(this.startGuard);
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
