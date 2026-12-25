import "fake-indexeddb/auto";
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  FlightController,
  SerialLink,
  Simulator,
  Unsupported,
  decodeBatteryState,
  type LinkFrame,
} from "../src/device";
import { MSP, frame, packed } from "../src/protocol";
function fakePort() {
  let input: ReadableStreamDefaultController<Uint8Array>;
  const writes: Uint8Array[] = [];
  return {
    writes,
    receive(command: number, payload = new Uint8Array(), error = false) {
      const b = frame(command, payload);
      b[2] = error ? 33 : 62;
      input.enqueue(b);
    },
    port: {
      readable: new ReadableStream<Uint8Array>({
        start(c) {
          input = c;
        },
      }),
      writable: new WritableStream<Uint8Array>({
        write(b) {
          writes.push(b);
        },
      }),
      open: async () => {},
      close: async () => {},
    } as unknown as SerialPort,
  };
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
describe("serial scheduling and faults", () => {
  it("pipelines telemetry, keeps batch order and lets Stop bypass outstanding reads", async () => {
    const mock = fakePort();
    const link = new SerialLink(mock.port);
    await link.open();
    const read = () =>
      link.batch([{ command: MSP.BATTERY }, { command: MSP.HX_SAMPLE }]);
    const pending = [read(), read(), read(), read()];
    await link.emergency(MSP.SET_MOTOR);
    const verify = link.request(MSP.MOTOR);
    expect(mock.writes).toHaveLength(5);
    expect(mock.writes.at(-1)![4]).toBe(MSP.SET_MOTOR);
    for (let i = 0; i < 4; i++) {
      mock.receive(MSP.BATTERY, new Uint8Array([i]));
      mock.receive(MSP.HX_SAMPLE, new Uint8Array([i + 10]));
    }
    expect(
      (await Promise.all(pending)).map((batch) =>
        batch.map((x) => x.payload[0]),
      ),
    ).toEqual([
      [0, 10],
      [1, 11],
      [2, 12],
      [3, 13],
    ]);
    mock.receive(MSP.MOTOR);
    await verify;
    await link.close();
  });
  it("fails closed when a later batch starts before the first HX reply", async () => {
    const mock = fakePort();
    const link = new SerialLink(mock.port);
    await link.open();
    const read = () =>
      link.batch([{ command: MSP.BATTERY }, { command: MSP.HX_SAMPLE }]);
    const pending = Promise.all(
      [read(), read()].map((p) => expect(p).rejects.toThrow("out-of-order")),
    );
    mock.receive(MSP.BATTERY);
    mock.receive(MSP.BATTERY);
    await pending;
    await link.close();
  });
  it("surfaces a blocked emergency write and refuses further throttle", async () => {
    vi.useFakeTimers();
    const mock = fakePort();
    const port = {
      ...mock.port,
      writable: new WritableStream<Uint8Array>({
        write: () => new Promise<void>(() => {}),
      }),
    } as SerialPort;
    const link = new SerialLink(port);
    await link.open();
    const stop = expect(link.emergency(MSP.SET_MOTOR)).rejects.toThrow(
      "Cut motor power",
    );
    await vi.advanceTimersByTimeAsync(251);
    await stop;
    await expect(link.send(MSP.SET_MOTOR)).rejects.toThrow("reconnect");
    await link.close();
  });
  it("prioritizes Stop over queued motor values and ignores unrelated responses", async () => {
    const mock = fakePort();
    const link = new SerialLink(mock.port);
    await link.open();
    const telemetry = link.request(MSP.BATTERY);
    const motor = link.request(MSP.SET_MOTOR, new Uint8Array([1, 2]), 2);
    const rejected = expect(motor).rejects.toThrow("Cancelled by stop");
    await link.emergency(MSP.SET_MOTOR, new Uint8Array([232, 3]));
    await rejected;
    expect(mock.writes).toHaveLength(2);
    expect([...mock.writes[1].slice(5, 7)]).toEqual([232, 3]);
    mock.receive(1);
    mock.receive(MSP.BATTERY, new Uint8Array([9]));
    expect([...(await telemetry)]).toEqual([9]);
    await link.close();
  });
  it("fails closed on a timeout and requires reconnecting", async () => {
    vi.useFakeTimers();
    const mock = fakePort();
    const link = new SerialLink(mock.port);
    await link.open();
    const rejected = expect(link.request(MSP.BATTERY)).rejects.toThrow(
      "timed out",
    );
    await vi.advanceTimersByTimeAsync(151);
    await rejected;
    await expect(link.request(MSP.BATTERY)).rejects.toThrow(
      "reconnect required",
    );
    await link.close();
  });
  it("bounds unacknowledged motor writes and lets emergency stop bypass a blocked writer", async () => {
    const mock = fakePort();
    const link = new SerialLink(mock.port);
    await link.open();
    await link.send(MSP.SET_MOTOR);
    const second = link.send(MSP.SET_MOTOR);
    await expect(link.send(MSP.SET_MOTOR)).rejects.toThrow("in progress");
    expect(mock.writes).toHaveLength(2);
    mock.receive(MSP.SET_MOTOR);
    await second;
    const third = link.send(MSP.SET_MOTOR);
    const cancelled = expect(third).rejects.toThrow("Cancelled by stop");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await link.emergency(MSP.SET_MOTOR, new Uint8Array([232, 3]));
    await cancelled;
    mock.receive(MSP.SET_MOTOR);
    await link.close();
    expect(mock.writes).toHaveLength(4);
    expect([...mock.writes.at(-1)!.slice(5, 7)]).toEqual([232, 3]);
  });
  it("keeps motor acknowledgements independent from telemetry requests", async () => {
    const mock = fakePort();
    const link = new SerialLink(mock.port);
    await link.open();
    const battery = link.request(MSP.BATTERY);
    await link.send(MSP.SET_MOTOR, new Uint8Array([232, 3]));
    expect(mock.writes).toHaveLength(2);
    mock.receive(MSP.SET_MOTOR);
    let settled = false;
    void battery.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    mock.receive(MSP.BATTERY, new Uint8Array([7]));
    expect([...(await battery)]).toEqual([7]);
    await link.close();
  });
  it("batches multiple requests into one write and matches replies by command", async () => {
    const mock = fakePort();
    const link = new SerialLink(mock.port);
    await link.open();
    const pending = link.batch([
      { command: MSP.BATTERY },
      { command: MSP.HX_SAMPLE },
    ]);
    await Promise.resolve();
    expect(mock.writes).toHaveLength(1);
    expect(mock.writes[0]).toHaveLength(
      frame(MSP.BATTERY).length + frame(MSP.HX_SAMPLE).length,
    );
    mock.receive(MSP.SET_MOTOR);
    mock.receive(MSP.HX_SAMPLE, new Uint8Array([3]));
    mock.receive(MSP.BATTERY, new Uint8Array([9]));
    const replies = await pending;
    expect(replies.map((reply) => reply.command)).toEqual([
      MSP.BATTERY,
      MSP.HX_SAMPLE,
    ]);
    expect([...replies[0].payload]).toEqual([9]);
    expect([...replies[1].payload]).toEqual([3]);
    const failed = link.batch([{ command: MSP.MOTOR_TELEMETRY }]);
    await Promise.resolve();
    mock.receive(MSP.MOTOR_TELEMETRY, new Uint8Array(), true);
    expect((await failed)[0].error).toBe(true);
    await link.close();
  });
});
describe("stock capability discovery", () => {
  function controller(changes: Partial<Record<number, Uint8Array>> = {}) {
    const responses: Partial<Record<number, Uint8Array>> = {
      [MSP.API]: new Uint8Array([0, 1, 47]),
      [MSP.VARIANT]: new TextEncoder().encode("BTFL"),
      [MSP.VERSION]: new Uint8Array([4, 5, 0]),
      [MSP.BOARD]: new TextEncoder().encode("CLRF"),
      5: new TextEncoder().encode("Oct 18 202612:00:006dbc421"),
      160: new Uint8Array(12),
      [MSP.FEATURE]: new Uint8Array(4),
      [MSP.MOTOR_CONFIG]: new Uint8Array([0, 0, 208, 7, 232, 3, 4, 14, 0, 0]),
      90: new Uint8Array([1, 1, 0, 6, 0, 0, 0, 0, 0, 0]),
      [MSP.BATTERY_CONFIG]: new Uint8Array([33, 42, 35, 0, 0, 1, 1]),
      [MSP.VOLTAGE_METER_CONFIG]: new Uint8Array([1, 5, 10, 0, 110, 10, 1]),
      [MSP.CURRENT_METER_CONFIG]: new Uint8Array([1, 6, 10, 1, 144, 1, 244, 1]),
      [MSP.STATUS]: new Uint8Array(10),
      [MSP.MOTOR]: new Uint8Array(16),
      ...changes,
    };
    const request = vi.fn(
      async (
        command: number,
        _payload?: Uint8Array,
        _priority?: number,
        _timeoutMs?: number,
      ) => {
        if (command === MSP.HX_SAMPLE && !(MSP.HX_SAMPLE in changes))
          throw new Unsupported("not implemented");
        return responses[command] ?? new Uint8Array();
      },
    );
    const send = vi.fn(async (_command: number, _payload: Uint8Array) => {});
    const batch = vi.fn(async (frames: LinkFrame[]) =>
      frames.map(({ command }) => ({
        command,
        payload: responses[command] ?? new Uint8Array(),
        error: false,
        receivedAt: performance.now(),
      })),
    );
    return {
      d: new FlightController({
        request,
        send,
        batch,
      } as unknown as SerialLink),
      request,
      send,
      batch,
    };
  }
  it("reads protocol from ADVANCED_CONFIG, telemetry flags from MOTOR_CONFIG", async () => {
    const { d } = controller();
    await d.discover();
    expect(d.identity).toMatchObject({
      name: "CLRF",
      motorCount: 4,
      hx711: false,
    });
  });
  it.each([
    [[4, 5, 5], "", "4.5.5", false],
    [[26, 6, 2], "2026.6.2", "2026.6.2", false],
    [[26, 12, 0], "2026.12.0", "2026.12.0", false],
    [[26, 12, 1], "2026.12.1-rc1", "2026.12.1-rc1", false],
    [[26, 12, 1], "2026.12.1", "2026.12.1", true],
    [[27, 6, 0], "", "2027.6.0", true],
    [[27, 13, 0], "", "2027.13.0", false],
  ])(
    "reads firmware version %j %s and detects the USB motor-stop fix",
    async (bytes, label, version, usbMotorKill) => {
      const suffix = label
        ? [label.length, ...new TextEncoder().encode(label)]
        : [];
      const { d } = controller({
        [MSP.VERSION]: new Uint8Array([...bytes, ...suffix]),
      });
      await d.discover();
      expect(d.identity).toMatchObject({ version, usbMotorKill });
    },
  );

  it("keeps stock bench support when a controller returns an unrelated HX711 reply", async () => {
    const { d } = controller({ [MSP.HX_SAMPLE]: new Uint8Array([1, 2]) });
    await d.discover();
    expect(d.identity.hx711).toBe(false);
  });
  it("reads ADC voltage and current meter settings from MSP", async () => {
    const { d } = controller();
    await d.discover();
    expect(d.meterSettings).toEqual({
      voltage: { id: 10, scale: 110, divider: 10, multiplier: 1 },
      current: { id: 10, source: "adc", scale: 400, offset: 500 },
    });
  });
  it("reads the active virtual current meter settings", async () => {
    const { d } = controller({
      [MSP.BATTERY_CONFIG]: new Uint8Array([33, 42, 35, 0, 0, 1, 2]),
      [MSP.CURRENT_METER_CONFIG]: new Uint8Array([
        2, 6, 10, 1, 144, 1, 0, 0, 6, 80, 0, 44, 1, 100, 0,
      ]),
    });
    await d.discover();
    expect(d.meterSettings.current).toEqual({
      id: 80,
      source: "virtual",
      scale: 300,
      offset: 100,
    });
  });
  it("honors scheduled ESC polls and holds the last reply between requests", async () => {
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const motorConfig = new Uint8Array(10);
    motorConfig[6] = 4;
    motorConfig[7] = 14;
    motorConfig[8] = 1;
    const { d, request, batch } = controller({
      [MSP.MOTOR_CONFIG]: motorConfig,
      [MSP.BATTERY]: new Uint8Array(11),
      [MSP.STATUS]: new Uint8Array(10),
    });
    await d.discover();
    expect(d.identity).toMatchObject({
      motorPoleCount: 14,
      motorTelemetrySupported: true,
    });
    const edt = request.mock.calls.find(
      ([command]) => command === MSP.SEND_DSHOT_COMMAND,
    );
    expect(edt).toBeTruthy();
    expect([...(edt![1] ?? [])]).toEqual([1, 0xff, 1, 13]);
    expect(edt![2]).toBe(2);
    expect(edt![3]).toBe(500);
    request.mockClear();
    batch.mockClear();
    let telemetryReads = 0;
    batch.mockImplementation(async (frames: LinkFrame[]) =>
      frames.map(({ command }) => {
        if (command === MSP.MOTOR_TELEMETRY) {
          telemetryReads++;
          return {
            command,
            receivedAt: clock,
            error: false,
            payload: packed(1 + 4 * 13, (v) => {
              v.setUint8(0, 4);
              for (let i = 0; i < 4; i++) {
                v.setUint32(1 + i * 13, telemetryReads * 1000 * (i + 1), true);
                v.setUint8(7 + i * 13, 40 + i + telemetryReads);
              }
            }),
          };
        }
        const payload =
          command === MSP.BATTERY
            ? new Uint8Array(11)
            : command === MSP.STATUS
              ? new Uint8Array(10)
              : new Uint8Array();
        return { command, receivedAt: clock, error: false, payload };
      }),
    );
    const samples = [];
    for (const time of [2, 21, 40, 64, 83]) {
      clock = time;
      samples.push(await d.sample(samples.length % 2 === 0));
    }
    expect(samples.map((sample) => sample.rpm![0])).toEqual([
      1000, 1000, 2000, 2000, 3000,
    ]);
    expect(samples.at(-1)!.escTemperature![0]).toBe(43);
    expect(samples.at(-1)!.escTelemetryInvalidPct).toEqual([0, 0, 0, 0]);
    expect(samples.at(-1)!.escTelemetryRejected).toEqual([0, 0, 0, 0]);
    expect(samples.map((s) => s.sourceTimeMs?.motorTelemetry)).toEqual([
      2, 2, 40, 40, 83,
    ]);
    expect(samples.map((s) => s.reportedRpm?.[0])).toEqual([
      1000,
      undefined,
      2000,
      undefined,
      3000,
    ]);
    const requested = batch.mock.calls.flatMap(([frames]) =>
      frames.map((entry) => entry.command),
    );
    expect(requested.filter((c) => c === MSP.MOTOR_TELEMETRY)).toHaveLength(3);
    expect(requested.filter((c) => c === MSP.STATUS)).toHaveLength(1);
    expect(requested.filter((c) => c === MSP.BATTERY)).toHaveLength(5);
  });
  it("timestamps each serialized source independently of batch completion", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const motorConfig = new Uint8Array(10);
    motorConfig[6] = 4;
    motorConfig[7] = 14;
    motorConfig[8] = 1;
    const telemetry = packed(1 + 4 * 13, (v) => {
      v.setUint8(0, 4);
      for (let i = 0; i < 4; i++) {
        v.setUint32(1 + i * 13, 1000 + i, true);
        v.setUint8(7 + i * 13, 60 + i);
      }
    });
    const hx = packed(17, (v) => {
      v.setUint8(0, 1);
      v.setInt32(1, -42010, true);
      v.setUint32(5, 1, true);
      v.setUint32(9, 5, true);
      v.setUint32(13, 1000, true);
    });
    const { d, batch } = controller({
      [MSP.MOTOR_CONFIG]: motorConfig,
      [MSP.MOTOR_TELEMETRY]: telemetry,
      [MSP.HX_SAMPLE]: hx,
      [MSP.BATTERY]: new Uint8Array(11),
      [MSP.STATUS]: new Uint8Array(10),
    });
    await d.discover();
    batch.mockImplementation(async (frames: LinkFrame[]) => {
      const wait = (ms: number) =>
        new Promise((resolve) => setTimeout(resolve, ms));
      const replies = [];
      for (const { command } of frames) {
        if (command === MSP.BATTERY) {
          await wait(10);
          replies.push({
            command,
            payload: new Uint8Array(11),
            error: false,
            receivedAt: performance.now(),
          });
        } else if (command === MSP.MOTOR_TELEMETRY) {
          await wait(5);
          replies.push({
            command,
            payload: telemetry,
            error: false,
            receivedAt: performance.now(),
          });
        } else if (command === MSP.HX_SAMPLE) {
          await wait(15);
          replies.push({
            command,
            payload: hx,
            error: false,
            receivedAt: performance.now(),
          });
        } else {
          replies.push({
            command,
            payload: new Uint8Array(10),
            error: false,
            receivedAt: performance.now(),
          });
        }
      }
      return replies;
    });
    const pending = d.sample();
    await vi.runAllTimersAsync();
    const measured = await pending;
    expect(measured.sourceTimeMs).toEqual({
      battery: 10,
      motorTelemetry: 15,
      hx: 10,
    });
  });
  it("keeps the last good ESC readings when an optional payload is malformed", async () => {
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const motorConfig = new Uint8Array(10);
    motorConfig[6] = 4;
    motorConfig[7] = 14;
    motorConfig[8] = 1;
    let malformed = false;
    const telemetry = packed(1 + 4 * 13, (v) => {
      v.setUint8(0, 4);
      for (let i = 0; i < 4; i++) {
        v.setUint32(1 + i * 13, 1000 + i, true);
        v.setUint8(7 + i * 13, 60 + i);
      }
    });
    const { d, batch } = controller({
      [MSP.MOTOR_CONFIG]: motorConfig,
      [MSP.BATTERY]: new Uint8Array(11),
      [MSP.STATUS]: new Uint8Array(10),
      [MSP.MOTOR_TELEMETRY]: telemetry,
    });
    await d.discover();
    batch.mockImplementation(async (frames: LinkFrame[]) =>
      frames.map(({ command }) => ({
        command,
        receivedAt: clock,
        error: false,
        payload:
          command === MSP.MOTOR_TELEMETRY
            ? malformed
              ? new Uint8Array([4, 0])
              : telemetry
            : command === MSP.BATTERY
              ? new Uint8Array(11)
              : new Uint8Array(10),
      })),
    );
    await expect(d.sample()).resolves.toBeDefined();
    clock += 200;
    malformed = true;
    const held = await d.sample();
    expect(held.escTelemetryRejected).toEqual([8, 8, 8, 8]);
    expect(held.escTelemetryInvalidPct).toEqual([10000, 10000, 10000, 10000]);
    expect(held.reportedRpm).toBeUndefined();
    expect(held.sourceTimeMs?.motorTelemetry).toBe(0);
    expect(held.rpm).toEqual([1000, 1001, 1002, 1003]);
    expect(held.escTemperature).toEqual([60, 61, 62, 63]);
  });
  it("rejects armed, reversible and non-DShot controllers", async () => {
    for (const changes of [
      { [MSP.STATUS]: packed(10, (v) => v.setUint32(6, 1, true)) },
      { [MSP.FEATURE]: packed(4, (v) => v.setUint32(0, 1 << 12, true)) },
      { 90: new Uint8Array([1, 1, 0, 0, 0, 0, 0, 0, 0, 0]) },
    ]) {
      await expect(controller(changes).d.discover()).rejects.toThrow();
    }
  });
  it("does not start a stock motor test if arming inhibition fails", async () => {
    const { d, request } = controller();
    await d.discover();
    request.mockImplementation(async (command: number) => {
      if (command === MSP.ARMING_DISABLE) throw Error("inhibit failed");
      return new Uint8Array(10);
    });
    await expect(d.begin()).rejects.toThrow("inhibit failed");
    expect(
      request.mock.calls.some(([command]) => command === MSP.SET_MOTOR),
    ).toBe(false);
  });
  it("sends motor outputs without awaiting an MSP reply", async () => {
    const { d, request, send } = controller();
    await d.discover();
    request.mockClear();
    await expect(d.motors([1100, 1000, 1000, 1000])).resolves.toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBe(MSP.SET_MOTOR);
    expect([...send.mock.calls[0][1]]).toEqual([76, 4, 232, 3, 232, 3, 232, 3]);
    expect(
      request.mock.calls.some(([command]) => command === MSP.SET_MOTOR),
    ).toBe(false);
  });
  it("saves per-motor DShot spin direction only while outputs are idle", async () => {
    const { d, request } = controller();
    await d.discover();
    await d.begin();
    request.mockClear();
    await d.motorDirection(1, true);
    expect(request).toHaveBeenCalledWith(
      MSP.SEND_DSHOT_COMMAND,
      new Uint8Array([1, 1, 2, 8, 12]),
      2,
      1000,
    );
    await d.motorDirection(1, false);
    expect(request).toHaveBeenLastCalledWith(
      MSP.SEND_DSHOT_COMMAND,
      new Uint8Array([1, 1, 2, 7, 12]),
      2,
      1000,
    );
    await d.motors([1000, 1100, 1000, 1000]);
    await expect(d.motorDirection(1, true)).rejects.toThrow("Stop all motors");
    await expect(d.motorDirection(4, true)).rejects.toThrow(
      "Invalid motor index",
    );
  });
  it.each([17, 18])(
    "uses %i-byte HX711 reads for browser tare, signed calibration and UID persistence",
    async (size) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      let raw = 100,
        sequence = 0;
      const offset = size - 17;
      const fixture = () =>
        packed(size, (v) => {
          v.setUint8(0, 1);
          if (offset) v.setUint8(1, 3);
          v.setInt32(offset + 1, raw, true);
          v.setUint32(offset + 5, ++sequence, true);
        });
      const uid = packed(12, (v) => v.setUint8(0, size));
      const connect = () =>
        controller({ [MSP.HX_SAMPLE]: fixture(), 160: uid });
      const { d, request } = connect();
      await d.discover();
      expect(d.identity.hx711).toBe(true);
      request.mockImplementation(async (command: number) =>
        command === MSP.HX_SAMPLE ? fixture() : new Uint8Array(10),
      );
      const tare = d.tare();
      await vi.advanceTimersByTimeAsync(1200);
      await tare;
      expect(d.calibration.offset).toBe(100);
      await d.saveCalibration();
      expect(d.calibration).toMatchObject({
        offset: 100,
        countsPerGram: 0,
        saved: true,
      });
      const tareReloaded = connect().d;
      await tareReloaded.discover();
      expect(tareReloaded.calibration).toEqual(d.calibration);
      raw = -41900;
      const calibrate = d.calibrate(100);
      await vi.advanceTimersByTimeAsync(1200);
      await calibrate;
      expect(d.calibration.countsPerGram).toBe(-420);
      await d.saveCalibration();
      expect(d.calibration.saved).toBe(true);
      const reconnected = connect().d;
      await reconnected.discover();
      expect(reconnected.calibration).toEqual(d.calibration);
      expect(
        request.mock.calls
          .filter(([c]) => c > 255)
          .every(([c]) => c === MSP.HX_SAMPLE),
      ).toBe(true);
      const previous = { ...d.calibration };
      raw = 0;
      request.mockImplementation(async (command: number) => {
        if (command === MSP.HX_SAMPLE) {
          const b = fixture();
          new DataView(b.buffer).setUint32(offset + 9, 251, true);
          return b;
        }
        return new Uint8Array(10);
      });
      const stale = expect(d.tare()).rejects.toThrow("stale");
      await vi.advanceTimersByTimeAsync(1200);
      await stale;
      expect(d.calibration).toEqual(previous);

      request.mockImplementation(async (command: number) => {
        if (command === MSP.HX_SAMPLE) {
          return packed(17, (v) => {
            v.setUint8(0, 1);
            v.setUint32(9, 0xffffffff, true);
          });
        }
        return new Uint8Array(10);
      });
      const noSample = expect(d.tare()).rejects.toThrow(
        "has not produced a sample",
      );
      await vi.advanceTimersByTimeAsync(1200);
      await noSample;
    },
  );
});
describe("battery telemetry and reboot", () => {
  const batteryState = (current: number, voltage: number, drawn = 0) =>
    packed(11, (v) => {
      v.setUint8(0, 6);
      v.setUint16(1, 1500, true);
      v.setUint8(3, 168);
      v.setUint16(4, drawn, true);
      v.setInt16(6, current, true); // 0.01 A steps
      v.setUint8(8, 0);
      v.setUint16(9, voltage, true); // 0.01 V steps
    });
  it("reads current from byte 6 without mixing in drawn capacity", () => {
    const { current, voltage } = decodeBatteryState(
      batteryState(1234, 1680, 5000),
      1,
      1,
    );
    expect(current).toBeCloseTo(12.34);
    expect(voltage).toBeCloseTo(16.8);
    // A byte-5 read would pull in the mAh-drawn high byte (5000 = 0x1388).
    expect(
      decodeBatteryState(batteryState(1234, 1680, 5000), 0, 1).current,
    ).toBeCloseTo(12.34);
  });
  it("distinguishes missing cells from a genuine zero current", () => {
    const payload = batteryState(0, 446);
    expect(decodeBatteryState(payload, 1, 1).current).toBe(0);
    payload[0] = 0;
    payload[8] = 3;
    expect(decodeBatteryState(payload, 1, 1)).toMatchObject({
      cellCount: 0,
      batteryState: 3,
      current: undefined,
      reportedCurrent: 0,
      voltage: 4.46,
    });
  });
  it("leaves unconfigured voltage and current sources empty", () => {
    expect(decodeBatteryState(batteryState(1234, 1680), 0, 0)).toMatchObject({
      voltage: undefined,
      current: undefined,
    });
    expect(() => decodeBatteryState(new Uint8Array(4), 1, 1)).toThrow(
      "Truncated",
    );
  });
  it("reboots through MSP_REBOOT", async () => {
    const request = vi.fn(
      async (
        _command: number,
        _payload: Uint8Array,
        _priority: number,
        _timeoutMs: number,
      ) => new Uint8Array(),
    );
    const d = new FlightController({ request } as unknown as SerialLink);
    await d.reboot();
    expect(request.mock.calls.at(-1)![0]).toBe(MSP.REBOOT);
  });
  it("writes voltage and current scales and persists them through EEPROM", async () => {
    const request = vi.fn(
      async (
        _command: number,
        _payload: Uint8Array,
        _priority?: number,
        _timeoutMs?: number,
      ) => new Uint8Array(),
    );
    const d = new FlightController({ request } as unknown as SerialLink);
    d.identity = { ...new Simulator().identity };
    d.meterSettings = {
      voltage: { id: 10, scale: 110, divider: 10, multiplier: 1 },
      current: { id: 10, source: "adc", scale: 400, offset: 500 },
    };
    await d.setVoltageScale(120);
    expect(request.mock.calls[0][0]).toBe(MSP.SET_VOLTAGE_METER_CONFIG);
    expect([...request.mock.calls[0][1]]).toEqual([10, 120, 10, 1]);
    expect(request.mock.calls[1][0]).toBe(MSP.EEPROM_WRITE);
    expect(d.meterSettings.voltage?.scale).toBe(120);

    request.mockClear();
    await d.setCurrentScale(350);
    expect(request.mock.calls[0][0]).toBe(MSP.SET_CURRENT_METER_CONFIG);
    expect([...request.mock.calls[0][1]]).toEqual([10, 94, 1, 244, 1]);
    expect(request.mock.calls[1][0]).toBe(MSP.EEPROM_WRITE);
    expect(d.meterSettings.current).toEqual({
      id: 10,
      source: "adc",
      scale: 350,
      offset: 500,
    });
  });
});
