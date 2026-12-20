import "fake-indexeddb/auto";
import { afterEach, describe, it, expect, vi } from "vitest";
import { RunController } from "../src/runner";
import { presets } from "../src/profiles";
import { Simulator } from "../src/device";
import { store } from "../src/storage";
class FakeWorker {
  static last: FakeWorker;
  onmessage?: (event: { data: unknown }) => void;
  onerror?: () => void;
  constructor() {
    FakeWorker.last = this;
  }
  postMessage() {}
  terminate() {}
  send(data: unknown) {
    this.onmessage?.({ data });
  }
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
describe("run lifecycle", () => {
  it("stops a cancelled countdown without subsequently starting motors", async () => {
    vi.stubGlobal("Worker", FakeWorker);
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
  it("aligns the recording clock and sampling grid with the throttle worker", async () => {
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "performance",
      ],
    });
    vi.stubGlobal("Worker", FakeWorker);
    vi.spyOn(store, "saveRun").mockResolvedValue();
    vi.spyOn(store, "appendRun").mockResolvedValue();
    const r = new RunController(
      new Simulator(),
      presets[1],
      [0],
      "",
      () => {},
      20,
    );
    const starting = r.start();
    await vi.advanceTimersByTimeAsync(3010);
    await starting;
    expect(FakeWorker.last).toBeDefined();
    expect(r.run.samples).toHaveLength(1);

    // Worker loading time is not part of the recorded run timeline.
    await vi.advanceTimersByTimeAsync(300);
    expect(r.run.samples).toHaveLength(1);
    FakeWorker.last.send({
      type: "started",
      time: performance.timeOrigin + performance.now(),
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(r.run.samples).toHaveLength(2);
    expect(r.run.samples[1].t).toBeCloseTo(50, 5);
    await vi.advanceTimersByTimeAsync(50);
    expect(r.run.samples).toHaveLength(3);
    expect(r.run.samples[2].t).toBeCloseTo(100, 5);

    await r.stop("done");
  });
});
