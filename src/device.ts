import { MAX_TELEMETRY_BATCHES } from "./timing";
import { HxClock } from "./hxClock";
import { loadCalibration, persistCalibration } from "./storage";
import { tareCalibration, weightCalibration } from "./calibration";
import { DSHOT, MSP, HX, Parser, frame, packed, view } from "./protocol";
import type { CliTransport } from "./cli";
import {
  EscTelemetryConditioner,
  ESC_TELEMETRY_FRAME_INVALID,
  type EscTelemetryOutput,
  type EscTelemetryReading,
} from "./telemetry";
import type {
  BenchDevice,
  Calibration,
  CurrentMeterSettings,
  Identity,
  MeterSettings,
  SampleMeasurement,
  VoltageMeterSettings,
} from "./types";

export type LinkFrame = { command: number; payload?: Uint8Array };
export type LinkReply = {
  command: number;
  payload: Uint8Array;
  error: boolean;
  receivedAt: number;
};
type SingleJob = {
  kind: "single";
  command: number;
  payload: Uint8Array;
  priority: number;
  resolve: (v: Uint8Array) => void;
  reject: (e: Error) => void;
  timeoutMs: number;
};
type BatchJob = {
  kind: "batch";
  frames: LinkFrame[];
  pending: Set<number>;
  replies: Map<number, LinkReply>;
  priority: number;
  resolve: (v: LinkReply[]) => void;
  reject: (e: Error) => void;
  timeoutMs: number;
};
type Job = (SingleJob | BatchJob) & { timer?: ReturnType<typeof setTimeout> };
const SUPERSEDED = new Uint8Array();
// The run scheduler selects motor polls. Outside playback limit to 10 Hz and the
// arming guard once a second. All requests for one sample share a single USB
// write, so an extra leg costs bytes rather than another round trip.
const MOTOR_TELEMETRY_INTERVAL_MS = 100;
const ARMING_CHECK_INTERVAL_MS = 1000;
export class Unsupported extends Error {}
export class SerialLink {
  private parser = new Parser();
  private queue: Job[] = [];
  // Betaflight processes one serial port in FIFO order. Only read-only
  // telemetry batches may overlap. Configuration and Stop readback are exclusive.
  private inFlight: Job[] = [];
  private reader?: ReadableStreamDefaultReader<Uint8Array>;
  private writer?: WritableStreamDefaultWriter<Uint8Array>;
  private closed = false;
  private faulted = false;
  private reading?: Promise<void>;
  private motorPending = 0;
  private motorWaiter?: (error?: Error) => void;
  // While a CLI session owns the port, raw text replaces MSP request/response
  // framing; anything sent as an MSP frame would be typed into the CLI instead.
  private rawSink?: (text: string) => void;
  private decoder = new TextDecoder();
  onFault: (e: Error) => void = () => {};
  constructor(private port: SerialPort) {}
  async open() {
    await this.port.open({ baudRate: 115200 });
    if (!this.port.readable || !this.port.writable)
      throw Error("Serial streams unavailable");
    this.reader = this.port.readable.getReader();
    this.writer = this.port.writable.getWriter();
    this.reading = this.readLoop();
  }
  private async readLoop() {
    try {
      while (!this.closed) {
        const { value, done } = await this.reader!.read();
        if (done) {
          if (!this.closed) throw Error("Serial port disconnected");
          break;
        }
        if (this.rawSink) {
          this.rawSink(this.decoder.decode(value!, { stream: true }));
          continue;
        }
        for (const f of this.parser.feed(value!)) {
          if (f.command === MSP.SET_MOTOR && this.motorPending) {
            this.motorPending--;
            if (f.error) {
              this.fail(new Unsupported("FC rejected motor outputs"));
              continue;
            }
            this.motorWaiter?.();
            continue;
          }
          const job = this.inFlight[0];
          if (!job) continue;
          if (job.kind === "batch") {
            if (!job.pending.has(f.command)) {
              if (
                this.inFlight
                  .slice(1)
                  .some(
                    (later) =>
                      later.kind === "batch" && later.pending.has(f.command),
                  )
              ) {
                this.fail(Error("Missing or out-of-order MSP telemetry reply"));
              }
              continue;
            }
            job.pending.delete(f.command);
            job.replies.set(f.command, {
              command: f.command,
              payload: f.payload,
              error: f.error,
              receivedAt: performance.now(),
            });
            if (job.pending.size) continue;
            clearTimeout(job.timer);
            this.inFlight.shift();
            job.resolve(
              job.frames.map((entry) => job.replies.get(entry.command)!),
            );
            void this.pump();
            continue;
          }
          if (job.command !== f.command) continue;
          clearTimeout(job.timer);
          this.inFlight.shift();
          if (f.error)
            job.reject(new Unsupported(`FC rejected MSP ${f.command}`));
          else job.resolve(f.payload);
          void this.pump();
        }
      }
    } catch (e) {
      if (!this.closed) this.fail(e instanceof Error ? e : Error(String(e)));
    }
  }
  request(
    command: number,
    payload: Uint8Array = new Uint8Array(),
    priority = 0,
    timeoutMs = 150,
  ) {
    return new Promise<Uint8Array>((resolve, reject) => {
      if (this.rawSink) {
        reject(Error("The flight controller CLI is open; close it first"));
        return;
      }
      if (this.closed || this.faulted) {
        reject(Error("Serial port closed or failed; reconnect required"));
        return;
      }
      if (command === MSP.SET_MOTOR) {
        for (const job of this.queue) {
          if (job.kind !== "single" || job.command !== command) continue;
          job.resolve(SUPERSEDED);
        }
        this.queue = this.queue.filter(
          (job) => job.kind !== "single" || job.command !== command,
        );
      }
      this.queue.push({
        kind: "single",
        command,
        payload,
        priority,
        resolve,
        reject,
        timeoutMs,
      });
      this.queue.sort((a, b) => b.priority - a.priority);
      void this.pump();
    });
  }
  // Sends several MSP requests in one USB write and collects their replies in
  // any order. The F411/Windows serial path costs a fixed latency per write /
  // reply cycle, so batching the sample legs turns three round trips into one.
  batch(frames: LinkFrame[], priority = 0, timeoutMs = 300) {
    return new Promise<LinkReply[]>((resolve, reject) => {
      if (this.rawSink) {
        reject(Error("The flight controller CLI is open; close it first"));
        return;
      }
      if (this.closed || this.faulted) {
        reject(Error("Serial port closed or failed; reconnect required"));
        return;
      }
      if (!frames.length) {
        resolve([]);
        return;
      }
      const commands = new Set(frames.map((entry) => entry.command));
      if (commands.size !== frames.length) {
        reject(Error("Duplicate command in MSP batch"));
        return;
      }
      this.queue.push({
        kind: "batch",
        frames,
        pending: commands,
        replies: new Map(),
        priority,
        resolve,
        reject,
        timeoutMs,
      });
      this.queue.sort((a, b) => b.priority - a.priority);
      void this.pump();
    });
  }
  private async pump() {
    if (this.closed || this.faulted || !this.queue.length) return;
    if (
      this.inFlight.length &&
      (this.inFlight.length >= MAX_TELEMETRY_BATCHES ||
        this.inFlight[0].kind !== "batch" ||
        this.queue[0].kind !== "batch")
    )
      return;
    const job = this.queue.shift()!;
    this.inFlight.push(job);
    const label =
      job.kind === "batch"
        ? job.frames.map((entry) => entry.command).join(",")
        : `${job.command}`;
    job.timer = setTimeout(
      () => this.fail(Error(`MSP ${label} response timed out`)),
      job.timeoutMs,
    );
    try {
      if (job.kind === "batch") {
        const parts = job.frames.map((entry) =>
          frame(entry.command, entry.payload),
        );
        const bytes = new Uint8Array(
          parts.reduce((total, part) => total + part.length, 0),
        );
        let offset = 0;
        for (const part of parts) {
          bytes.set(part, offset);
          offset += part.length;
        }
        await this.writer!.write(bytes);
      } else {
        await this.writer!.write(frame(job.command, job.payload));
      }
    } catch (e) {
      this.fail(e instanceof Error ? e : Error(String(e)));
    }
  }
  // A stalled OS write can block even an emergency frame. Fail visibly and
  // require a reconnect. The queued zero must remain the last write.
  private async writeMotorFrame(bytes: Uint8Array) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.writer!.write(bytes),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                Error("Motor write timed out. Cut motor power and reconnect"),
              ),
            250,
          );
        }),
      ]);
    } catch (e) {
      if (!this.faulted) this.fail(e instanceof Error ? e : Error(String(e)));
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  // Keep the telemetry request slot free. Allow at most two unacknowledged
  // motor writes so a slow FC cannot accumulate an entire ramp ahead of Stop.
  async send(command: number, payload: Uint8Array = new Uint8Array()) {
    if (this.rawSink)
      throw Error("The flight controller CLI is open; close it first");
    if (this.closed || this.faulted)
      throw Error("Serial port closed or failed; reconnect required");
    const motor = command === MSP.SET_MOTOR;
    if (motor) {
      if (this.motorPending >= 2)
        throw Error("Motor write already in progress");
      this.motorPending++;
    }
    await this.writeMotorFrame(frame(command, payload));
    if (motor && this.motorPending >= 2) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => this.fail(Error("Motor acknowledgement timed out")),
          200,
        );
        this.motorWaiter = (error) => {
          clearTimeout(timer);
          this.motorWaiter = undefined;
          if (error) reject(error);
          else resolve();
        };
      });
    }
  }
  private cancelMotorWrites(error: Error) {
    this.motorPending = 0;
    this.motorWaiter?.(error);
  }
  private fail(error: Error) {
    this.faulted = true;
    this.cancel(error);
    if (!this.closed) this.onFault(error);
  }
  async emergency(command: number, payload: Uint8Array = new Uint8Array()) {
    if (this.rawSink) throw Error("The flight controller CLI is open");
    this.cancelMotorWrites(Error("Cancelled by stop"));
    for (const job of this.queue) job.reject(Error("Cancelled by stop"));
    this.queue = [];
    if (this.closed) throw Error("Serial port closed");
    await this.writeMotorFrame(frame(command, payload));
  }
  private cancel(error: Error) {
    this.cancelMotorWrites(error);
    for (const job of this.inFlight) {
      clearTimeout(job.timer);
      job.reject(error);
    }
    this.inFlight = [];
    for (const job of this.queue) job.reject(error);
    this.queue = [];
  }
  beginRaw(sink: (text: string) => void) {
    this.cancel(Error("Superseded by the CLI session"));
    this.parser = new Parser();
    this.decoder = new TextDecoder();
    this.rawSink = sink;
  }
  endRaw() {
    this.rawSink = undefined;
    this.decoder = new TextDecoder();
    this.parser = new Parser();
  }
  async write(bytes: Uint8Array) {
    if (this.closed || this.faulted)
      throw Error("Serial port closed or failed; reconnect required");
    await this.writer!.write(bytes);
  }
  async close() {
    this.closed = true;
    this.fail(Error("Connection closed"));
    await this.reader?.cancel().catch(() => {});
    await this.reading;
    this.reader?.releaseLock();
    this.writer?.releaseLock();
    await this.port.close().catch(() => {});
  }
}

export class FlightController implements BenchDevice {
  readonly pipelinedSamples = true;
  identity!: Identity;
  calibration: Calibration = { offset: 0, countsPerGram: 0, saved: false };
  meterSettings: MeterSettings = {};
  private tared = false;
  private readonly hxClock = new HxClock();
  private lastArmingCheckAt?: number;
  private lastMotorTelemetryRequestAt?: number;
  private lastMotorTelemetryAt?: number;
  private dshotTelemetryEnabled = false;
  private motorTelemetry?: EscTelemetryOutput;
  private escTelemetryConditioner = new EscTelemetryConditioner();
  private commandedOutputs: number[] = [];
  constructor(readonly link: SerialLink) {}
  async discover() {
    const api = await this.link.request(MSP.API);
    view(api, 3);
    if (api[1] !== 1 || api[2] < 42)
      throw Error("Requires Betaflight MSP API 1.42 or newer (major 1)");
    const variant = new TextDecoder().decode(
      await this.link.request(MSP.VARIANT),
    );
    if (variant !== "BTFL") throw Error("This device is not Betaflight");
    const version = await this.link.request(MSP.VERSION);
    view(version, 3);
    const [major, month, patch] = version;
    // CalVer builds report the year as an offset from 2000. API 1.47 added
    // the full version string as a length-prefixed field after the three bytes.
    const numericVersion = `${major >= 25 ? 2000 + major : major}.${month}.${patch}`;
    const versionText =
      version.length > 3
        ? new TextDecoder().decode(version.subarray(4, 4 + version[3]))
        : "";
    const releaseVersion =
      version.length === 3 ||
      (version[3] === numericVersion.length && versionText === numericVersion);
    // Betaflight #15866 first shipped in 2026.12.1.
    const usbMotorKill =
      releaseVersion &&
      month >= 1 &&
      month <= 12 &&
      (major > 26 || (major === 26 && month === 12 && patch >= 1));
    const board = await this.link.request(MSP.BOARD);
    view(board, 4);
    const buildInfo = await this.link.request(5);
    view(buildInfo, 26);
    const build = new TextDecoder().decode(buildInfo.subarray(0, 26));
    const uidBytes = await this.link.request(160);
    view(uidBytes, 12);
    const uid = [...uidBytes]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    const feature = await this.link.request(MSP.FEATURE);
    if (view(feature, 4).getUint32(0, true) & (1 << 12))
      throw Error("Reversible/3D motor mode is unsupported");
    const config = await this.link.request(MSP.MOTOR_CONFIG);
    view(config, 10);
    // MOTOR_CONFIG exposes count and telemetry flags; ADVANCED_CONFIG exposes protocol.
    this.motorTelemetrySupported = !!(config[8] || config[9]);
    this.dshotTelemetryEnabled = !!config[8];
    const motorCount = config[6];
    const motorPoleCount = config[7] || 14;
    if (motorCount < 1 || motorCount > 8)
      throw Error("Unsupported motor count");
    this.commandedOutputs = Array(motorCount).fill(1000);
    const advanced = await this.link.request(90);
    view(advanced, 10);
    if (![5, 6, 7].includes(advanced[3]) || advanced[9] !== 0)
      throw Error(
        "Configure conventional DShot150/300/600 before using Betabench",
      );
    const battery = await this.link.request(MSP.BATTERY_CONFIG);
    view(battery, 7);
    const state = await this.link.request(MSP.STATUS);
    if (view(state, 10).getUint32(6, true) & 1)
      throw Error("FC is armed. Disarm before connecting");
    let hx711 = false;
    try {
      hx711 =
        hxSampleOffset(await this.link.request(MSP.HX_SAMPLE)) !== undefined;
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
    }
    this.identity = {
      name: new TextDecoder().decode(board.subarray(0, 4)),
      build,
      uid,
      version: versionText.startsWith(`${numericVersion}-`)
        ? versionText
        : numericVersion,
      api: `${api[1]}.${api[2]}`,
      motorCount,
      motorPoleCount,
      motorTelemetrySupported: this.motorTelemetrySupported,
      hx711,
      simulated: false,
      usbMotorKill,
      voltageSource: battery[5],
      currentSource: battery[6],
    };
    const saved = await loadCalibration(uid);
    if (
      saved &&
      Number.isFinite(saved.offset) &&
      Number.isFinite(saved.countsPerGram)
    )
      this.calibration = { ...saved, saved: true };
    try {
      this.meterSettings.voltage = await this.readVoltageMeterSettings();
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
    }
    try {
      this.meterSettings.current = await this.readCurrentMeterSettings();
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
    }
    if (this.dshotTelemetryEnabled) {
      await this.ensureStopped();
      await this.enableExtendedDshotTelemetry();
    }
    return this;
  }
  private async readVoltageMeterSettings(): Promise<
    VoltageMeterSettings | undefined
  > {
    if (this.identity.voltageSource !== 1) return undefined;
    const data = await this.link.request(MSP.VOLTAGE_METER_CONFIG);
    if (!data.length) return undefined;
    let offset = 1;
    for (let i = 0; i < data[0]; i++) {
      if (offset >= data.length) break;
      const length = data[offset];
      if (length < 5 || offset + 1 + length > data.length)
        throw Error("Truncated MSP voltage meter configuration");
      const id = data[offset + 1];
      const type = data[offset + 2];
      // VOLTAGE_METER_ID_BATTERY_1 / ADC resistor divider.
      if (id === 10 && type === 0)
        return {
          id,
          scale: data[offset + 3],
          divider: data[offset + 4],
          multiplier: data[offset + 5],
        };
      offset += 1 + length;
    }
    return undefined;
  }
  private async readCurrentMeterSettings(): Promise<
    CurrentMeterSettings | undefined
  > {
    const source = this.identity.currentSource;
    if (source !== 1 && source !== 2) return undefined;
    const id = source === 1 ? 10 : 80;
    const type = source === 1 ? 1 : 0;
    const data = await this.link.request(MSP.CURRENT_METER_CONFIG);
    if (!data.length) return undefined;
    let offset = 1;
    for (let i = 0; i < data[0]; i++) {
      if (offset >= data.length) break;
      const length = data[offset];
      if (length < 6 || offset + 1 + length > data.length)
        throw Error("Truncated MSP current meter configuration");
      if (data[offset + 1] === id && data[offset + 2] === type) {
        const v = view(data, offset + 7);
        return {
          id,
          source: source === 1 ? "adc" : "virtual",
          scale: v.getInt16(offset + 3, true),
          offset: v.getInt16(offset + 5, true),
        };
      }
      offset += 1 + length;
    }
    return undefined;
  }

  async begin() {
    await this.ensureStopped();
    await this.link.request(MSP.ARMING_DISABLE, new Uint8Array([1, 0]), 2);
    await this.motors(Array(this.identity.motorCount).fill(1000));
    await this.enableExtendedDshotTelemetry();
  }
  async motors(values: number[]) {
    if (
      values.length !== this.identity.motorCount ||
      !values.every((v) => Number.isInteger(v) && v >= 1000 && v <= 2000)
    )
      throw Error("Invalid motor outputs");
    const data = packed(values.length * 2, (v) =>
      values.forEach((n, i) => v.setUint16(i * 2, n, true)),
    );
    await this.link.send(MSP.SET_MOTOR, data);
    this.commandedOutputs = [...values];
    return true;
  }
  async motorDirection(index: number, reversed: boolean) {
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= this.identity.motorCount
    )
      throw Error("Invalid motor index");
    if (this.commandedOutputs.some((value) => value > 1000))
      throw Error("Stop all motors before reversing direction");
    await this.link.request(
      MSP.SEND_DSHOT_COMMAND,
      new Uint8Array([
        DSHOT.COMMAND_TYPE_BLOCKING,
        index,
        2,
        reversed ? DSHOT.SPIN_DIRECTION_REVERSED : DSHOT.SPIN_DIRECTION_NORMAL,
        DSHOT.SAVE_SETTINGS,
      ]),
      2,
      1000,
    );
  }
  async stop() {
    const data = packed(this.identity.motorCount * 2, (v) => {
      for (let i = 0; i < this.identity.motorCount; i++)
        v.setUint16(i * 2, 1000, true);
    });
    await this.link.emergency(MSP.SET_MOTOR, data);
    this.commandedOutputs = Array(this.identity.motorCount).fill(1000);
    const state = view(
      await this.link.request(MSP.MOTOR, new Uint8Array(), 3),
      this.identity.motorCount * 2,
    );
    for (let i = 0; i < this.identity.motorCount; i++)
      if (state.getUint16(i * 2, true) > 1000)
        throw Error("FC did not confirm stopped outputs");
  }
  private async ensureStopped() {
    const state = await this.link.request(MSP.STATUS);
    if (view(state, 10).getUint32(6, true) & 1) throw Error("FC is armed");
    const outputs = view(
      await this.link.request(MSP.MOTOR),
      this.identity.motorCount * 2,
    );
    for (let i = 0; i < this.identity.motorCount; i++)
      if (outputs.getUint16(i * 2, true) > 1000)
        throw Error("Stop all motors first");
  }
  async sample(motorPoll?: boolean): Promise<SampleMeasurement> {
    const requestedAt = performance.now();
    const checkArming =
      this.lastArmingCheckAt === undefined ||
      requestedAt - this.lastArmingCheckAt >= ARMING_CHECK_INTERVAL_MS;
    if (checkArming) this.lastArmingCheckAt = requestedAt;
    const pollMotorTelemetry =
      this.motorTelemetrySupported &&
      (motorPoll ??
        (this.lastMotorTelemetryRequestAt === undefined ||
          requestedAt - this.lastMotorTelemetryRequestAt >=
            MOTOR_TELEMETRY_INTERVAL_MS));
    if (pollMotorTelemetry) this.lastMotorTelemetryRequestAt = requestedAt;
    const frames: LinkFrame[] = [{ command: MSP.BATTERY }];
    if (checkArming) frames.push({ command: MSP.STATUS });
    if (pollMotorTelemetry) frames.push({ command: MSP.MOTOR_TELEMETRY });
    if (this.identity.hx711) frames.push({ command: MSP.HX_SAMPLE });
    const replies = await this.link.batch(frames);
    const byCommand = new Map(replies.map((reply) => [reply.command, reply]));
    const battery = byCommand.get(MSP.BATTERY)!;
    if (battery.error) throw Error(`FC rejected MSP ${MSP.BATTERY}`);
    const batteryAt = battery.receivedAt;
    const status = byCommand.get(MSP.STATUS);
    if (status) {
      if (status.error) throw Error(`FC rejected MSP ${MSP.STATUS}`);
      if (view(status.payload, 10).getUint32(6, true) & 1)
        throw Error("FC armed during motor test");
    }
    const motorTelemetry = byCommand.get(MSP.MOTOR_TELEMETRY);
    const reportedRpm = motorTelemetry
      ? this.applyMotorTelemetry(motorTelemetry)
      : undefined;
    const { voltage, current, reportedCurrent, cellCount, batteryState } =
      decodeBatteryState(
        battery.payload,
        this.identity.voltageSource,
        this.identity.currentSource,
      );
    let hx: ReturnType<typeof decodeHxSample> | Record<string, never> = {};
    let hxTime: number | undefined;
    const hxReply = byCommand.get(MSP.HX_SAMPLE);
    if (hxReply) {
      if (hxReply.error)
        throw new Unsupported(`FC rejected MSP ${MSP.HX_SAMPLE}`);
      hx = decodeHxSample(hxReply.payload, this.calibration);
      hxTime = this.hxClock.read(
        hx.fcTime,
        hx.hxSequence,
        hx.hxAgeMs,
        requestedAt,
        hxReply.receivedAt,
      );
    }
    return {
      voltage,
      current,
      reportedCurrent,
      cellCount,
      batteryState,
      power:
        voltage !== undefined && current !== undefined
          ? voltage * current
          : undefined,
      outputs: [],
      ...this.motorTelemetry,
      ...hx,
      reportedRpm,
      sourceTimeMs: {
        battery: batteryAt,
        motorTelemetry: this.lastMotorTelemetryAt,
        hx: hxTime,
      },
    };
  }
  private motorTelemetrySupported = true;
  // Betaflight only sends the DShot EDT enable command while arming. Betabench
  // drives motors disarmed, so send it explicitly whenever outputs are idle.
  private async enableExtendedDshotTelemetry() {
    if (!this.dshotTelemetryEnabled) return;
    try {
      await this.link.request(
        MSP.SEND_DSHOT_COMMAND,
        new Uint8Array([1, 0xff, 1, 13]),
        2,
        500,
      );
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
    }
  }
  private applyMotorTelemetry(reply: LinkReply) {
    if (reply.error) {
      this.motorTelemetrySupported = false;
      this.identity.motorTelemetrySupported = false;
      return;
    }
    const data = reply.payload;
    const n = data[0];
    if (n !== this.identity.motorCount || data.length !== 1 + n * 13) {
      this.motorTelemetry = this.escTelemetryConditioner.hold(
        this.identity.motorCount,
        ESC_TELEMETRY_FRAME_INVALID,
      );
      return;
    }
    const v = view(data, 1 + n * 13);
    const readings: EscTelemetryReading[] = [];
    for (let i = 0; i < n; i++) {
      const record = 1 + i * 13;
      readings.push({
        rpm: v.getUint32(record, true),
        invalidPct: v.getUint16(record + 4, true),
        temperature: data[record + 6],
      });
    }
    this.lastMotorTelemetryAt = reply.receivedAt;
    this.motorTelemetry = this.escTelemetryConditioner.update(
      readings,
      this.commandedOutputs,
      reply.receivedAt,
    );
    return readings.map((reading) => reading.rpm);
  }

  private async capture() {
    if (!this.identity.hx711) throw Error("HX711 firmware is unavailable");
    await this.ensureStopped();
    const end = performance.now() + 1100;
    const values: number[] = [];
    let sequence: number | undefined;
    // A single stale poll must not abort the capture: the sensor free-runs at a
    // fixed rate, so one slow read can land between conversions. Collect what is
    // fresh and only fail if nothing usable arrived in the whole window.
    let reason = "reported no samples";
    while (performance.now() < end) {
      const s = decodeHxSample(await this.link.request(MSP.HX_SAMPLE));
      if (!(s.hxStatus & HX.CONFIGURED)) reason = "is not configured";
      else if (s.hxStatus & HX.SATURATED) reason = "is saturated";
      else if (s.hxSequence === 0) reason = "has not produced a sample";
      else if (!(s.hxStatus & HX.FRESH)) reason = "is stale";
      else if (s.hxSequence !== sequence) {
        values.push(s.raw!);
        sequence = s.hxSequence;
        reason = "";
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    if (!values.length) throw Error(`HX711 ${reason}`);
    return values;
  }
  async tare() {
    this.calibration = tareCalibration(await this.capture(), this.calibration);
    this.tared = true;
  }
  async calibrate(grams: number) {
    if (!this.tared && !this.calibration.saved)
      throw Error("Tare the unloaded stand first");
    this.calibration = weightCalibration(
      await this.capture(),
      this.calibration,
      grams,
    );
  }
  async saveCalibration() {
    await this.ensureStopped();
    if (!this.tared && !this.calibration.saved)
      throw Error("Tare the unloaded stand first");
    if (
      !Number.isFinite(this.calibration.offset) ||
      !Number.isFinite(this.calibration.countsPerGram)
    )
      throw Error("Tare the unloaded stand first");
    const saved = { ...this.calibration, saved: true };
    await persistCalibration(this.identity.uid!, saved);
    const readback = await loadCalibration(this.identity.uid!);
    if (
      !readback ||
      readback.offset !== saved.offset ||
      readback.countsPerGram !== saved.countsPerGram
    )
      throw Error("Calibration save verification failed");
    this.calibration = saved;
  }
  async setVoltageScale(scale: number) {
    const settings = this.meterSettings.voltage;
    if (this.identity.voltageSource !== 1 || !settings)
      throw Error("Voltage scale is only available for the ADC voltage meter");
    if (!Number.isInteger(scale) || scale < 1 || scale > 255)
      throw Error("Voltage scale must be an integer from 1 to 255");
    const payload = packed(4, (v) => {
      v.setUint8(0, settings.id);
      v.setUint8(1, scale);
      v.setUint8(2, settings.divider);
      v.setUint8(3, settings.multiplier);
    });
    await this.link.request(MSP.SET_VOLTAGE_METER_CONFIG, payload, 2, 500);
    this.meterSettings = {
      ...this.meterSettings,
      voltage: { ...settings, scale },
    };
    await this.link.request(MSP.EEPROM_WRITE, new Uint8Array(), 3, 3000);
  }
  async setCurrentScale(scale: number) {
    const settings = this.meterSettings.current;
    if (!settings)
      throw Error("Current scale is only available for ADC or virtual current");
    if (!Number.isInteger(scale) || scale === 0 || Math.abs(scale) > 16000)
      throw Error("Current scale must be an integer from -16000 to 16000");
    const payload = packed(5, (v) => {
      v.setUint8(0, settings.id);
      v.setInt16(1, scale, true);
      v.setInt16(3, settings.offset, true);
    });
    await this.link.request(MSP.SET_CURRENT_METER_CONFIG, payload, 2, 500);
    this.meterSettings = {
      ...this.meterSettings,
      current: { ...settings, scale },
    };
    await this.link.request(MSP.EEPROM_WRITE, new Uint8Array(), 3, 3000);
  }
  get transport(): CliTransport {
    return this.link;
  }
  async reboot() {
    await this.link.request(MSP.REBOOT, new Uint8Array(), 3, 500);
  }
  async close() {
    await this.stop().catch(() => {});
    await this.link.close();
  }
}
// MSP_BATTERY_STATE layout: u8 cell count, u16 capacity (mAh), u8 legacy voltage
// (0.1 V), u16 mAh drawn, i16 current (0.01 A), u8 state, u16 voltage (0.01 V).
// Current sits at byte 6, not byte 5 - reading one byte early mixed in the drawn
// capacity high byte and reported a wildly wrong, far too large current.
export function decodeBatteryState(
  data: Uint8Array,
  voltageSource: number,
  currentSource: number,
) {
  const v = view(data, 11);
  const cellCount = v.getUint8(0);
  const batteryState = v.getUint8(8);
  const reportedCurrent = currentSource ? v.getInt16(6, true) / 100 : undefined;
  // Betaflight clears the current meter while the disarmed battery detector
  // reports no cells. Its 0 A is a sentinel, not a valid power measurement.
  return {
    voltage: voltageSource ? v.getUint16(9, true) / 100 : undefined,
    cellCount,
    batteryState,
    reportedCurrent,
    current:
      cellCount && batteryState !== 3 && batteryState !== 4
        ? reportedCurrent
        : undefined,
  };
}

function hxSampleOffset(data: Uint8Array) {
  const legacyFlags = HX.CONFIGURED | HX.FRESH | HX.SATURATED;
  if (data.length === 17 && (data[0] & ~HX.CONFIGURED) === 0) return 0;
  if (data.length === 18 && data[0] === 1 && (data[1] & ~legacyFlags) === 0)
    return 1;
}

export function decodeHxSample(data: Uint8Array, calibration?: Calibration) {
  const offset = hxSampleOffset(data);
  if (offset === undefined)
    throw Error("Incompatible HX711 firmware; install the HX711-only build");
  const v = view(data);
  const flags = data[offset];
  const configured = !!(flags & HX.CONFIGURED);
  const raw = v.getInt32(offset + 1, true);
  const sequence = v.getUint32(offset + 5, true);
  const ageMs = v.getUint32(offset + 9, true);
  const fresh =
    sequence > 0 && ageMs <= 250 && (offset === 0 || !!(flags & HX.FRESH));
  const saturated =
    raw === -8388608 || raw === 8388607 || !!(flags & HX.SATURATED);
  const status =
    (configured ? HX.CONFIGURED : 0) |
    (fresh ? HX.FRESH : 0) |
    (saturated ? HX.SATURATED : 0);
  const valid =
    configured &&
    fresh &&
    !saturated &&
    !!calibration &&
    Number.isFinite(calibration.offset) &&
    Number.isFinite(calibration.countsPerGram) &&
    Math.abs(calibration.countsPerGram) >= 0.0001;
  return {
    fcTime: v.getUint32(offset + 13, true),
    raw: configured ? raw : undefined,
    hxStatus: status,
    hxSequence: sequence,
    hxAgeMs: ageMs,
    hxValid: valid,
    thrustG: valid
      ? (raw - calibration!.offset) / calibration!.countsPerGram
      : undefined,
    calibration: calibration ? { ...calibration } : undefined,
  };
}

export class Simulator implements BenchDevice {
  identity: Identity = {
    name: "Virtual CLRACINGF4",
    version: "2026.6.1",
    api: "1.47",
    motorCount: 4,
    motorPoleCount: 14,
    motorTelemetrySupported: true,
    hx711: true,
    simulated: true,
    usbMotorKill: true,
    voltageSource: 1,
    currentSource: 1,
  };
  calibration: Calibration = { offset: 0, countsPerGram: 420, saved: true };
  meterSettings: MeterSettings = {
    voltage: { id: 10, scale: 110, divider: 10, multiplier: 1 },
    current: { id: 10, source: "adc", scale: 400, offset: 0 },
  };
  private values = [1000, 1000, 1000, 1000];
  private reversed = [false, false, false, false];
  private active = false;
  private sequence = 0;
  async begin() {
    this.active = true;
  }
  async motors(values: number[]) {
    if (!this.active) throw Error("Simulator session stopped");
    this.values = [...values];
  }
  async motorDirection(index: number, reversed: boolean) {
    if (!this.active) throw Error("Simulator session stopped");
    if (!Number.isInteger(index) || index < 0 || index >= this.values.length)
      throw Error("Invalid motor index");
    if (this.values.some((value) => value > 1000))
      throw Error("Stop all motors before reversing direction");
    this.reversed[index] = reversed;
  }
  async stop() {
    this.values.fill(1000);
    this.active = false;
  }
  async sample() {
    const loads = this.values.map((v) => (v - 1000) / 1000);
    const total = loads.reduce((a, b) => a + b, 0);
    const trueCurrent = 0.15 + loads.reduce((a, b) => a + 22 * b * b, 0);
    const trueVoltage = 16.8 - trueCurrent * 0.014;
    const voltageScale = this.meterSettings.voltage?.scale ?? 110;
    const currentScale = this.meterSettings.current?.scale ?? 400;
    const currentOffset = this.meterSettings.current?.offset ?? 0;
    const voltage = trueVoltage * (voltageScale / 110);
    const current = trueCurrent * (400 / currentScale) + currentOffset / 1000;
    const rpm = loads.map((p) => Math.round(p * 26000));
    return {
      fcTime: Math.floor(performance.now() * 1000) >>> 0,
      voltage,
      current,
      power: current * voltage,
      rpm,
      escTemperature: loads.map((p, i) => Math.round(24 + 55 * p * p + i * 2)),
      thrustG: loads.reduce((a, b) => a + 850 * b * b, 0),
      raw: Math.round(total * 850 * 420),
      hxSequence: ++this.sequence,
      hxAgeMs: 0,
      hxValid: true,
      hxStatus: HX.CONFIGURED | HX.FRESH,
      calibration: { ...this.calibration },
      outputs: [...this.values],
    };
  }
  async tare() {
    await new Promise((r) => setTimeout(r, 1000));
    this.calibration = {
      ...this.calibration,
      offset: Math.round(Math.random() * 10),
      saved: false,
    };
  }
  async calibrate(grams: number) {
    if (!(grams > 0)) throw Error("Enter positive grams");
    await new Promise((r) => setTimeout(r, 1000));
    this.calibration = {
      ...this.calibration,
      countsPerGram: 420,
      saved: false,
    };
  }
  async saveCalibration() {
    this.calibration = { ...this.calibration, saved: true };
  }
  async setVoltageScale(scale: number) {
    if (!Number.isInteger(scale) || scale < 1 || scale > 255)
      throw Error("Voltage scale must be an integer from 1 to 255");
    this.meterSettings = {
      ...this.meterSettings,
      voltage: {
        ...(this.meterSettings.voltage ?? {
          id: 10,
          divider: 10,
          multiplier: 1,
        }),
        scale,
      },
    };
  }
  async setCurrentScale(scale: number) {
    if (!Number.isInteger(scale) || scale === 0 || Math.abs(scale) > 16000)
      throw Error("Current scale must be an integer from -16000 to 16000");
    this.meterSettings = {
      ...this.meterSettings,
      current: {
        ...(this.meterSettings.current ?? {
          id: 10,
          source: "adc",
          offset: 0,
        }),
        scale,
      },
    };
  }
  get transport(): CliTransport {
    return this;
  }
  private cliSink?: (text: string) => void;
  private cliEntered = false;
  private cliInput = "";
  private cliTimer?: ReturnType<typeof setTimeout>;
  beginRaw(sink: (text: string) => void) {
    clearTimeout(this.cliTimer);
    this.cliSink = sink;
    this.cliEntered = false;
    this.cliInput = "";
    // The real FC waits for a 100 ms idle guard before entering the CLI.
    this.cliTimer = setTimeout(() => {
      this.cliEntered = true;
      this.cliSink?.(
        "\r\nEntering CLI Mode, type 'exit' to reboot, or 'help'\r\n# ",
      );
    }, 30);
  }
  endRaw() {
    clearTimeout(this.cliTimer);
    this.cliSink = undefined;
    this.cliEntered = false;
    this.cliInput = "";
  }
  async write(bytes: Uint8Array) {
    const sink = this.cliSink;
    if (!sink || !this.cliEntered) return; // '#' handshake bytes are dropped
    for (const char of new TextDecoder().decode(bytes)) {
      if (char === "\r" || char === "\n") {
        const line = this.cliInput;
        this.cliInput = "";
        sink(`\r\n${line ? this.cliReply(line) : ""}\r\n# `);
        if (/^exit\b/i.test(line)) this.cliEntered = false;
      } else if (char >= " " && char <= "~") {
        this.cliInput += char;
        sink(char);
      }
    }
  }
  private cliReply(command: string) {
    const head = command.trim().split(/\s+/)[0].toLowerCase();
    if (head === "save") return "# Simulator: settings saved";
    if (head === "feature") return "# Simulator: feature updated";
    if (head === "set") return "# Simulator: setting updated";
    if (head === "version")
      return "# Betaflight / CLRACINGF4 (CLRF) 2026.6.1\r\n# Simulator build";
    if (head === "status") return `# Simulator: ${this.values.length} motors`;
    if (head === "resource")
      return [
        "resource BEEPER 1 B04",
        "resource MOTOR 1 B00",
        "resource MOTOR 2 B01",
        "resource MOTOR 3 B02",
        "resource MOTOR 4 B03",
        "resource SERIAL_TX 1 A09",
        "resource SERIAL_RX 1 A10",
        "resource SERIAL_TX 4 A00",
        "resource SERIAL_RX 4 A01",
        "resource HX711_SCK 1 A00",
        "resource HX711_DOUT 1 A01",
      ].join("\r\n");
    if (head === "exit") return "### leaving CLI mode, no reboot";
    if (head === "diff" || head === "dump")
      return "# Simulator configuration\r\nset gyro_sync_denom = 1";
    return `###ERROR: unknown command '${head}'`;
  }
  async reboot() {
    await this.stop();
  }
  async close() {
    await this.stop();
  }
}
