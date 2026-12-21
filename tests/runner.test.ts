import "fake-indexeddb/auto";
import { afterEach, describe, it, expect, vi } from "vitest";
import { RunController } from "../src/runner";
import { evaluate, presets } from "../src/profiles";
import { Simulator } from "../src/device";
import { store } from "../src/storage";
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
    const r = new RunController(
      new Simulator(),
      presets[0],
      [0],
      "",
      () => {},
      50,
    );
    expect(r.run.sampleRateHz).toBe(50);
    expect(
      new RunController(new Simulator(), presets[0], [0], "", () => {}, 1).run
        .sampleRateHz,
    ).toBe(10);
    expect(
      new RunController(new Simulator(), presets[0], [0], "", () => {}, 100).run
        .sampleRateHz,
    ).toBe(50);
  });
  async function playback(rate: number, latency = 0, setup = 0) {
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
    const r = new RunController(d, presets[0], [0], "", () => {}, rate);
    const starting = r.start();
    await vi.advanceTimersByTimeAsync(3001 + setup);
    await starting;
    return { r, motors };
  }

  it.each([
    [50, 0, 0],
    [50, 67, 333],
    [20, 15, 712],
    [30, 0, 101],
    [10, 93, 444],
  ])(
    "keeps one playback origin at %i Hz with %i ms reads and %i ms preflight",
    async (rate, latency, setup) => {
      const { r, motors } = await playback(rate, latency, setup);
      await vi.advanceTimersByTimeAsync(28000);
      expect(r.run.state).toBe("complete");
      expect(r.run.timing).toBe("profile-monotonic-v1");
      expect(motors).toHaveBeenCalledTimes(1400);
      const samples = r.run.samples;
      expect(samples[0]).toMatchObject({
        t: 0,
        commandTimeMs: 0,
        throttle: 3.5,
        latencyMs: latency,
      });
      for (const [i, s] of samples.entries()) {
        expect(s.t).toBeGreaterThan(i ? samples[i - 1].t : -1);
        expect(s.commandTimeMs).toBeLessThanOrEqual(s.t);
        expect(s.t - s.commandTimeMs!).toBeLessThan(20);
        expect(s.throttle).toBe(
          evaluate(r.run.profile, s.commandTimeMs!).throttle,
        );
      }
      expect(motors.mock.calls[200][0][0]).toBe(
        evaluate(presets[0], 4000).output,
      );
      expect(motors.mock.calls[950][0][0]).toBe(
        evaluate(presets[0], 19000).output,
      );
      if (rate === 50 && !latency)
        expect(samples[950]).toMatchObject({ t: 19000, throttle: 50 });
    },
  );
  it("aborts after a scheduling stall before sending another command", async () => {
    const { r, motors } = await playback(50);
    vi.spyOn(performance, "now").mockReturnValue(performance.now() + 300);
    await vi.advanceTimersByTimeAsync(20);
    expect(r.run.state).toBe("aborted");
    expect(motors).toHaveBeenCalledTimes(1);
  });
  it("stops on stale telemetry even with a pending read", async () => {
    const { r } = await playback(50, 600);
    await vi.advanceTimersByTimeAsync(650);
    expect(r.run.state).toBe("aborted");
    expect(r.run.samples).toEqual([]);
  });
});
