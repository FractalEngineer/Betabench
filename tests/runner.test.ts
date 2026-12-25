import "fake-indexeddb/auto";
import { afterEach, describe, it, expect, vi } from "vitest";
import { RunController } from "../src/runner";
import { evaluate, presets } from "../src/profiles";
import { Simulator } from "../src/device";
import { store } from "../src/storage";
import type { Tick } from "../src/playback";
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
describe("run lifecycle", () => {
  it("stops a cancelled countdown without subsequently starting motors", async () => {
    const d = new Simulator();
    const begin = vi.spyOn(d, "begin");
    const stopped = vi.spyOn(d, "stop");
    const r = new RunController(d, presets[1], [0], "", () => {});
    const start = r.start();
    await r.stop("Cancelled");
    await start;
    expect(begin).not.toHaveBeenCalled();
    expect(stopped).toHaveBeenCalled();
    expect(r.run.state).toBe("aborted");
  });
  it("rejects an empty motor selection before beginning", () => {
    expect(
      () => new RunController(new Simulator(), presets[0], [], "", () => {}),
    ).toThrow();
  });
  it("records a valid log rate and clamps unsupported values", () => {
    const defaults = new RunController(
      new Simulator(),
      presets[0],
      [0],
      "",
      () => {},
    ).run;
    expect(defaults.sampleRateHz).toBe(25);
    expect(defaults.playback?.commandHz).toBe(100);
    const r = new RunController(
      new Simulator(),
      presets[0],
      [0],
      "",
      () => {},
      20,
    );
    expect(r.run.sampleRateHz).toBe(20);
    expect(
      new RunController(new Simulator(), presets[0], [0], "", () => {}, 15).run
        .sampleRateHz,
    ).toBe(15);
    expect(
      new RunController(new Simulator(), presets[0], [0], "", () => {}, 1).run
        .sampleRateHz,
    ).toBe(5);
    expect(
      new RunController(new Simulator(), presets[0], [0], "", () => {}, 50).run
        .sampleRateHz,
    ).toBe(50);
    expect(
      new RunController(new Simulator(), presets[0], [0], "", () => {}, 100).run
        .sampleRateHz,
    ).toBe(100);
  });
  async function playback(
    rate: number,
    latency = 0,
    setup = 0,
    profile = presets[0],
  ) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    vi.spyOn(store, "saveRun").mockResolvedValue();
    vi.spyOn(store, "appendRun").mockResolvedValue();
    const d = new Simulator();
    const sample = d.sample.bind(d);
    let preview = true;
    vi.spyOn(d, "sample").mockImplementation(async () => {
      const delay = preview ? setup : latency;
      preview = false;
      if (delay) await new Promise((r) => setTimeout(r, delay));
      return sample();
    });
    const motors = vi.spyOn(d, "motors");
    const r = new RunController(d, profile, [0], "", () => {}, rate);
    const starting = r.start();
    await vi.advanceTimersByTimeAsync(3001 + setup);
    await starting;
    return { r, motors, reads: vi.mocked(d.sample) };
  }

  it.each([
    [5, 0, 0],
    [25, 0, 0],
    [50, 0, 0],
    [75, 0, 0],
    [100, 0, 0],
    [20, 0, 0],
    [20, 67, 333],
    [15, 15, 712],
    [10, 0, 101],
    [10, 93, 444],
  ])(
    "keeps one playback origin at %i Hz with %i ms reads and %i ms preflight",
    async (rate, latency, setup) => {
      const { r, motors, reads } = await playback(rate, latency, setup);
      await vi.advanceTimersByTimeAsync(28500);
      expect(r.run.state).toBe("complete");
      expect(r.run.timing).toBe("profile-synchronous-v1");
      expect(motors).toHaveBeenCalledTimes(2800);
      expect(r.run.playback).toMatchObject({
        commandCount: 2800,
        maxCommandDelayMs: 0,
      });
      const samples = r.run.samples;
      if (!latency) {
        expect(samples).toHaveLength(rate * 28);
        const polls = reads.mock.calls
          .slice(1)
          .filter((args: unknown[]) => args[0] === true);
        expect(polls).toHaveLength(Math.min(50, rate) * 28);
      }
      expect(samples[0]).toMatchObject({
        t: 0,
        commandTimeMs: 0,
        throttle: 3.5,
        latencyMs: latency,
      });
      for (const [i, s] of samples.entries()) {
        expect(s.t).toBeGreaterThan(i ? samples[i - 1].t : -1);
        expect(s.commandTimeMs).toBeLessThanOrEqual(s.t);
        expect(s.t - s.commandTimeMs!).toBeLessThan(10);
        expect(s.throttle).toBe(
          evaluate(r.run.profile, s.commandTimeMs!).throttle,
        );
      }
      expect(motors.mock.calls[400][0][0]).toBe(
        evaluate(presets[0], 4000).output,
      );
      expect(motors.mock.calls[1900][0][0]).toBe(
        evaluate(presets[0], 19000).output,
      );
      for (const s of samples) {
        expect(s.acquiredTimeMs).toBeCloseTo(s.t + s.latencyMs!);
      }
      if (rate === 20 && !latency) {
        const onGrid = samples.find((s) => s.t === 19000);
        expect(onGrid).toMatchObject({ t: 19000, throttle: 50 });
      }
    },
  );
  it("records actual acquisition time and achieved rate at the 20 Hz target", async () => {
    const { r } = await playback(20, 45, 0, presets[1]);
    await vi.advanceTimersByTimeAsync(12500);
    expect(r.run.state).toBe("complete");
    expect(r.run.samples[0]).toMatchObject({
      t: 0,
      acquiredTimeMs: 45,
      latencyMs: 45,
    });
    expect(r.run.achievedSampleRateHz).toBeCloseTo(20, 2);
  });
  it("reports a lower achieved rate when reads miss the log grid", async () => {
    const { r } = await playback(20, 80, 0, presets[1]);
    await vi.advanceTimersByTimeAsync(12500);
    expect(r.run.state).toBe("complete");
    expect(r.run.sampleRateHz).toBe(20);
    expect(r.run.achievedSampleRateHz).toBeCloseTo(10, 2);
  });
  it("keeps the next slot when a sample overruns by less than half a period", async () => {
    const { r } = await playback(20, 55, 0, presets[1]);
    await vi.advanceTimersByTimeAsync(12500);
    expect(r.run.state).toBe("complete");
    expect(r.run.achievedSampleRateHz).toBeCloseTo(16.7, 1);
    expect(
      r.run.samples.some(
        (sample) => sample.t === 50 && sample.latencyMs! >= 60,
      ),
    ).toBe(true);
    for (const [i, s] of r.run.samples.entries()) {
      expect(s.t).toBeGreaterThan(i ? r.run.samples[i - 1].t : -1);
      expect(s.acquiredTimeMs).toBeCloseTo(s.t + s.latencyMs!);
    }
  });
  it("logs and commands every profile point at its exact logical time", async () => {
    const profile = {
      ...presets[1],
      id: "off-grid-steps",
      name: "Off-grid steps",
      points: [
        { id: "p0", timeMs: 0, throttle: 20 },
        { id: "p1", timeMs: 135, throttle: 20 },
        { id: "p2", timeMs: 135, throttle: 60 },
        { id: "p3", timeMs: 275, throttle: 60 },
        { id: "p4", timeMs: 275, throttle: 30 },
        { id: "p5", timeMs: 435, throttle: 30 },
        { id: "p6", timeMs: 435, throttle: 100 },
        { id: "p7", timeMs: 500, throttle: 0 },
      ],
    };
    const { r, motors } = await playback(20, 0, 0, profile);
    await vi.advanceTimersByTimeAsync(600);
    expect(r.run.state).toBe("complete");
    // 50 regular 10 ms commands plus the three off-grid profile points.
    expect(motors).toHaveBeenCalledTimes(53);
    for (const timeMs of [0, 135, 275, 435]) {
      const sample = r.run.samples.find((entry) => entry.t === timeMs);
      const expected = evaluate(profile, timeMs);
      expect(sample).toMatchObject({
        t: timeMs,
        commandTimeMs: timeMs,
        throttle: expected.throttle,
        requestedOutputs: [expected.output, 1000, 1000, 1000],
        outputs: [expected.output, 1000, 1000, 1000],
      });
    }
    for (const [i, sample] of r.run.samples.entries()) {
      expect(sample.t).toBeGreaterThan(i ? r.run.samples[i - 1].t : -1);
      expect(sample.commandTimeMs).toBeLessThanOrEqual(sample.t);
      expect(sample.t - sample.commandTimeMs!).toBeLessThan(10);
    }
  });
  it("preserves source timestamps when the sample promise resolves later", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    vi.spyOn(store, "saveRun").mockResolvedValue();
    vi.spyOn(store, "appendRun").mockResolvedValue();
    const d = new Simulator();
    const read = d.sample.bind(d);
    let preview = true;
    vi.spyOn(d, "sample").mockImplementation(async () => {
      if (preview) {
        preview = false;
        return read();
      }
      await new Promise((resolve) => setTimeout(resolve, 60));
      return {
        ...(await read()),
        sourceTimeMs: {
          battery: performance.now() - 45,
          motorTelemetry: performance.now() - 30,
          hx: performance.now() - 20,
        },
      };
    });
    const r = new RunController(d, presets[1], [0], "", () => {}, 50);
    const starting = r.start();
    await vi.advanceTimersByTimeAsync(3001);
    await starting;
    await vi.advanceTimersByTimeAsync(70);
    expect(r.run.samples[0]).toMatchObject({
      t: 0,
      latencyMs: 60,
      batteryTimeMs: 15,
      motorTelemetryTimeMs: 30,
      hxTimeMs: 40,
    });
    await r.stop("done");
  });
  it("aborts rather than extending the profile for missed boundaries", async () => {
    const profile = {
      ...presets[1],
      id: "busy-boundaries",
      name: "Busy boundaries",
      points: [
        { id: "q0", timeMs: 0, throttle: 0 },
        { id: "q1", timeMs: 45, throttle: 10 },
        { id: "q2", timeMs: 45, throttle: 50 },
        { id: "q3", timeMs: 85, throttle: 50 },
        { id: "q4", timeMs: 100, throttle: 0 },
      ],
    };
    const { r } = await playback(50, 30, 0, profile);
    await vi.advanceTimersByTimeAsync(250);
    expect(r.run.state).toBe("aborted");
    expect(r.run.reason).toBe("Missed profile boundary");
    expect(r.run.samples.every((s) => s.acquiredTimeMs! <= 100)).toBe(true);
    expect(r.run.samples[0]).toMatchObject({
      t: 0,
      commandTimeMs: 0,
      latencyMs: 30,
    });
    for (const [i, sample] of r.run.samples.entries()) {
      expect(sample.t).toBeGreaterThan(i ? r.run.samples[i - 1].t : -1);
      expect(sample.commandTimeMs).toBeLessThanOrEqual(sample.t);
    }
  });
  it("aborts after a scheduling stall before sending another command", async () => {
    const { r, motors } = await playback(50);
    vi.spyOn(performance, "now").mockReturnValue(performance.now() + 300);
    await vi.advanceTimersByTimeAsync(20);
    expect(r.run.state).toBe("aborted");
    expect(motors).toHaveBeenCalledTimes(1);
  });
  it("stops at the endpoint even if the last read is still pending", async () => {
    const profile = {
      ...presets[1],
      points: [
        { id: "a", timeMs: 0, throttle: 60 },
        { id: "b", timeMs: 100, throttle: 60 },
      ],
    };
    const { r } = await playback(50, 80, 0, profile);
    await vi.advanceTimersByTimeAsync(101);
    expect(r.run.state).toBe("complete");
    expect(r.run.samples).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(r.run.samples).toHaveLength(1);
  });
  it("stops on stale telemetry even with a pending read", async () => {
    const { r } = await playback(50, 600);
    await vi.advanceTimersByTimeAsync(650);
    expect(r.run.state).toBe("aborted");
    expect(r.run.samples).toEqual([]);
  });
  it.each([50, 100])(
    "sustains %i Hz with USB responses returned in 16 ms packets",
    async (rate) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      vi.spyOn(store, "saveRun").mockResolvedValue();
      vi.spyOn(store, "appendRun").mockResolvedValue();
      const d = Object.assign(new Simulator(), { pipelinedSamples: true });
      const sample = d.sample.bind(d);
      let preview = true,
        pending = 0,
        maxPending = 0;
      vi.spyOn(d, "sample").mockImplementation(async () => {
        const result = await sample();
        if (preview) {
          preview = false;
          return result;
        }
        maxPending = Math.max(maxPending, ++pending);
        const now = performance.now();
        const wait = Math.ceil((now + (rate === 100 ? 19 : 9)) / 16) * 16 - now;
        await new Promise((resolve) => setTimeout(resolve, wait));
        pending--;
        return result;
      });
      let stoppedAt = 0,
        firstCommandAt = 0;
      const motors = d.motors.bind(d);
      vi.spyOn(d, "motors").mockImplementation((values) => {
        firstCommandAt ||= performance.now();
        return motors(values);
      });
      vi.spyOn(d, "stop").mockImplementation(async () => {
        stoppedAt = performance.now();
        await new Promise((resolve) => setTimeout(resolve, 40));
      });
      const r = new RunController(d, presets[0], [1], "", () => {}, rate);
      void r.start();
      await vi.advanceTimersByTimeAsync(31200);
      expect(stoppedAt - firstCommandAt).toBe(28000);
      expect(r.run.state).toBe("complete");
      expect(
        vi
          .mocked(d.sample)
          .mock.calls.slice(1)
          .filter((args: unknown[]) => args[0] === true),
      ).toHaveLength(1400);
      expect(maxPending).toBe(rate === 100 ? 4 : 2);
      expect(r.run.samples).toHaveLength(rate * 28);
      expect(r.run.playback?.commandCount).toBe(2800);
      r.run.samples.forEach((s, i) => {
        expect(s.t).toBe((i * 1000) / rate);
        expect(s.commandIssuedMs).toBe(s.t);
        expect(s.latencyMs).toBeGreaterThanOrEqual(0);
      });
    },
  );
  it("stops independently of an unresolved motor write", async () => {
    const { r, motors } = await playback(25);
    motors.mockImplementationOnce(() => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(300);
    expect(r.run.state).toBe("aborted");
    expect(r.run.reason).toContain("250 ms");
    expect(motors).toHaveBeenCalledTimes(2);
  });
  it("keeps a valid 25 Hz log slot when its 100 Hz write expired in transit", async () => {
    const terminate = vi.fn();
    let receive!: (event: { data: Tick | "ready" }) => void;
    vi.stubGlobal("window", {});
    vi.stubGlobal(
      "Worker",
      class {
        set onmessage(callback: typeof receive) {
          receive = callback;
        }
        postMessage() {}
        terminate = terminate;
      },
    );
    const { r, motors } = await playback(25);
    receive({ data: "ready" });
    const send = (timeMs: number, sampleAt?: number) =>
      receive({
        data: {
          sampleAt,
          command: {
            timeMs,
            boundary: timeMs === 0,
            ...evaluate(r.run.profile, timeMs),
          },
        },
      });
    send(0, 0);
    await vi.advanceTimersByTimeAsync(30);
    send(30);
    await vi.advanceTimersByTimeAsync(22);
    send(40, 40);
    await vi.advanceTimersByTimeAsync(1);
    expect(motors).toHaveBeenCalledTimes(2);
    expect(r.run.samples.at(-1)).toMatchObject({
      t: 40,
      commandTimeMs: 30,
      commandIssuedMs: 30,
      acquiredTimeMs: 52,
    });
    await r.stop("Emergency stop");
    expect(terminate).toHaveBeenCalledOnce();
    send(50);
    expect(motors).toHaveBeenCalledTimes(2);
  });
});
