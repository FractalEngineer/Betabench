import { openDB } from "idb";
import type { Profile, Run, Sample } from "./types";
import { validateProfile } from "./profiles";
import { sampleAcquiredMs } from "./timing";
let connection: ReturnType<typeof openDB> | undefined;
const db = () =>
  (connection ??= openDB("betabench", 3, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) {
        db.createObjectStore("profiles", { keyPath: "id" });
        db.createObjectStore("runs", { keyPath: "id" });
      }
      if (oldVersion < 2)
        db.createObjectStore("chunks", { keyPath: ["runId", "start"] });
      db.createObjectStore("calibrations");
    },
  }));
export const store = {
  async profiles(): Promise<Profile[]> {
    return (await (await db()).getAll("profiles")).map(validateProfile);
  },
  async saveProfile(p: Profile) {
    await (await db()).put("profiles", validateProfile(p));
  },
  async runs(): Promise<Run[]> {
    const d = await db();
    const runs: (Run & { sampleCount?: number })[] = await d.getAll("runs");
    for (const r of runs) {
      r.profile = validateProfile(r.profile);
      if (r.state === "running") {
        r.state = "interrupted";
        r.reason = "Browser session ended before completion";
        await d.put("runs", r);
      }
      if (r.sampleCount !== undefined) {
        const chunks = await d.getAll(
          "chunks",
          IDBKeyRange.bound([r.id, 0], [r.id, Number.MAX_SAFE_INTEGER]),
        );
        r.samples = chunks.flatMap(
          (chunk: { samples: Sample[] }) => chunk.samples,
        );
        delete r.sampleCount;
      }
    }
    return runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  },
  async saveRun(r: Run) {
    const d = await db();
    const tx = d.transaction(["runs", "chunks"], "readwrite");
    const previous = await tx.objectStore("runs").get(r.id);
    const start = previous?.sampleCount ?? 0;
    if (r.samples.length > start)
      await tx.objectStore("chunks").put({
        runId: r.id,
        start,
        samples: structuredClone(r.samples.slice(start)),
      });
    await tx.objectStore("runs").put({
      ...structuredClone(r),
      samples: [],
      sampleCount: r.samples.length,
    });
    await tx.done;
  },
  async updateRunNotes(id: string, notes: string) {
    const d = await db();
    const tx = d.transaction("runs", "readwrite");
    const current = await tx.store.get(id);
    if (!current) throw Error("Saved run not found");
    await tx.store.put({ ...current, notes });
    await tx.done;
  },
  async appendRun(metadata: Run, samples: Sample[], start: number) {
    const d = await db();
    const tx = d.transaction(["runs", "chunks"], "readwrite");
    const previous = await tx.objectStore("runs").get(metadata.id);
    if ((previous?.sampleCount ?? 0) !== start) {
      tx.abort();
      throw Error("Run log sequence mismatch");
    }
    if (samples.length)
      await tx
        .objectStore("chunks")
        .put({ runId: metadata.id, start, samples });
    await tx
      .objectStore("runs")
      .put({ ...metadata, samples: [], sampleCount: start + samples.length });
    await tx.done;
  },
  async deleteRun(id: string) {
    const d = await db();
    const tx = d.transaction(["runs", "chunks"], "readwrite");
    await tx.objectStore("runs").delete(id);
    await tx
      .objectStore("chunks")
      .delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]));
    await tx.done;
  },
};
export function download(
  name: string,
  body: string,
  type = "application/json",
) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function exportFilename(run: Run, extension: "csv" | "json") {
  const raw = run.notes.trim() || run.profile.name.trim() || run.id;
  let base = raw
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^\.+|\.+$/g, "")
    .trim()
    .slice(0, 120)
    .trim()
    .replace(/\.+$/g, "");
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base)) base = `${base}_`;
  return `${base || run.id}.${extension}`;
}
export function csv(run: Run) {
  const quote = (v: unknown) =>
    v === undefined || v === null ? "" : `"${String(v).replaceAll('"', '""')}"`;
  const head = [
    "time_ms",
    "acquired_time_ms",
    "fc_time_us",
    "throttle_pct",
    "transmitted_motor_outputs",
    "requested_motor_outputs",
    "fc_motor_outputs",
    "voltage_V",
    "current_A",
    "power_W",
    "rpm",
    "esc_temperature_C",
    "thrust_g",
    "hx_raw",
    "hx_sequence",
    "hx_age_ms",
    "hx_valid",
    "latency_ms",
    "command_time_ms",
    "battery_time_ms",
    "motor_telemetry_time_ms",
    "hx_time_ms",
    "esc_telemetry_invalid_pct",
    "esc_telemetry_rejected",
    "playback_clock",
    "command_hz",
    "command_issued_ms",
    "sample_requested_ms",
    "cell_count",
    "battery_state",
    "reported_current_A",
    "reported_rpm",
  ];
  return [
    head.join(","),
    ...run.samples.map((s) => {
      return [
        s.t,
        sampleAcquiredMs(s),
        s.fcTime,
        s.throttle,
        s.outputs.join(";"),
        s.requestedOutputs?.join(";"),
        s.fcOutputs?.join(";"),
        s.voltage,
        s.current,
        s.power,
        s.rpm?.join(";"),
        s.escTemperature?.join(";"),
        s.thrustG,
        s.raw,
        s.hxSequence,
        s.hxAgeMs,
        s.hxValid,
        s.latencyMs,
        s.commandTimeMs,
        s.batteryTimeMs,
        s.motorTelemetryTimeMs,
        s.hxTimeMs,
        s.escTelemetryInvalidPct?.join(";"),
        s.escTelemetryRejected?.join(";"),
        run.playback?.clock,
        run.playback?.commandHz,
        s.commandIssuedMs,
        s.sampleRequestedMs,
        s.cellCount,
        s.batteryState,
        s.reportedCurrent,
        s.reportedRpm?.join(";"),
      ]
        .map(quote)
        .join(",");
    }),
  ].join("\r\n");
}
export function validateRun(value: unknown): Run {
  const r = value as Run;
  if (
    !r ||
    r.version !== 1 ||
    typeof r.id !== "string" ||
    typeof r.startedAt !== "string" ||
    !Number.isFinite(Date.parse(r.startedAt)) ||
    !["complete", "aborted", "interrupted"].includes(r.state) ||
    !Array.isArray(r.selected) ||
    !r.selected.every((i) => Number.isInteger(i) && i >= 0 && i < 8) ||
    !r.identity ||
    typeof r.identity.name !== "string" ||
    typeof r.notes !== "string" ||
    typeof r.identity.version !== "string" ||
    typeof r.identity.api !== "string" ||
    !Number.isInteger(r.identity.motorCount) ||
    r.identity.motorCount < 1 ||
    r.identity.motorCount > 8 ||
    !Array.isArray(r.samples) ||
    r.samples.length > 200000
  )
    throw Error("Invalid run file");
  const profile = validateProfile(r.profile);
  if (
    r.playback !== undefined &&
    (!r.playback ||
      r.playback.clock !== "worker" ||
      r.playback.commandHz !== 100 ||
      !Number.isSafeInteger(r.playback.commandCount) ||
      r.playback.commandCount < 0 ||
      !Number.isFinite(r.playback.maxCommandDelayMs) ||
      r.playback.maxCommandDelayMs < 0)
  )
    throw Error("Invalid playback metadata");
  for (const s of r.samples) {
    if (
      !s ||
      !Number.isFinite(s.t) ||
      s.t < 0 ||
      !Number.isFinite(s.throttle) ||
      s.throttle < 0 ||
      s.throttle > 100 ||
      !Array.isArray(s.outputs) ||
      !s.outputs.every((n) => Number.isInteger(n) && n >= 1000 && n <= 2000)
    )
      throw Error("Invalid measurement");
    for (const key of [
      "acquiredTimeMs",
      "commandIssuedMs",
      "sampleRequestedMs",
      "cellCount",
      "batteryState",
      "reportedCurrent",
      "voltage",
      "current",
      "power",
      "thrustG",
      "raw",
      "hxAgeMs",
      "batteryTimeMs",
      "motorTelemetryTimeMs",
      "hxTimeMs",
    ] as const)
      if (s[key] !== undefined && !Number.isFinite(s[key]))
        throw Error("Invalid measurement value");
    if (
      s.reportedRpm !== undefined &&
      (!Array.isArray(s.reportedRpm) ||
        s.reportedRpm.length !== r.identity.motorCount ||
        !s.reportedRpm.every(
          (rpm) => Number.isInteger(rpm) && rpm >= 0 && rpm <= 0xffffffff,
        ))
    )
      throw Error("Invalid reported RPM");
    for (const key of ["rpm", "escTemperature"] as const)
      if (
        s[key] !== undefined &&
        (!Array.isArray(s[key]) ||
          !s[key].every((n) => n == null || Number.isFinite(n)))
      )
        throw Error("Invalid motor telemetry");
    if (
      s.escTelemetryInvalidPct !== undefined &&
      (!Array.isArray(s.escTelemetryInvalidPct) ||
        !s.escTelemetryInvalidPct.every(
          (n) => Number.isInteger(n) && n >= 0 && n <= 10000,
        ))
    )
      throw Error("Invalid ESC telemetry quality");
    if (
      s.escTelemetryRejected !== undefined &&
      (!Array.isArray(s.escTelemetryRejected) ||
        !s.escTelemetryRejected.every(
          (n) => Number.isInteger(n) && n >= 0 && n <= 15,
        ))
    )
      throw Error("Invalid ESC telemetry status");
  }
  const copy = structuredClone(r);
  for (const sample of copy.samples)
    for (const key of ["rpm", "escTemperature"] as const)
      if (sample[key]) sample[key] = sample[key].map((n) => n ?? undefined);
  return { ...copy, profile };
}

export async function loadCalibration(uid: string) {
  return (await db()).get("calibrations", uid);
}
export async function persistCalibration(
  uid: string,
  calibration: import("./types").Calibration,
) {
  await (await db()).put("calibrations", calibration, uid);
}

// Keep a snapshot independent of edits and deletions in the run library.
// Listing charts only reads their small directory entries.
export type SweepEntry = {
  id: string;
  name: string;
  createdAt?: string;
  description?: string;
};
let sweepConnection: ReturnType<typeof openDB> | undefined;
const sweepDB = () =>
  (sweepConnection ??= openDB("betabench-sweeps", 1, {
    upgrade(db) {
      db.createObjectStore("directory", { keyPath: "id" });
      db.createObjectStore("snapshots");
    },
  }));
export const sweepStore = {
  async list(): Promise<SweepEntry[]> {
    const entries: SweepEntry[] = await (await sweepDB()).getAll("directory");
    return entries.sort((a, b) =>
      (b.createdAt ?? "").localeCompare(a.createdAt ?? ""),
    );
  },
  async read(id: string): Promise<Run[]> {
    return (await sweepDB()).get("snapshots", id);
  },
  async save(entry: SweepEntry, runs: Run[]) {
    const tx = (await sweepDB()).transaction(
      ["directory", "snapshots"],
      "readwrite",
    );
    tx.objectStore("directory").add(entry);
    tx.objectStore("snapshots").add(runs, entry.id);
    await tx.done;
  },
  async rename(id: string, title: string) {
    const name = title.trim();
    if (!name) throw Error("Enter a chart title.");
    const tx = (await sweepDB()).transaction("directory", "readwrite");
    const entry = await tx.store.get(id);
    if (!entry) throw Error("Saved chart not found.");
    await tx.store.put({ ...entry, name });
    await tx.done;
  },
  async remove(id: string) {
    const tx = (await sweepDB()).transaction(
      ["directory", "snapshots"],
      "readwrite",
    );
    tx.objectStore("directory").delete(id);
    tx.objectStore("snapshots").delete(id);
    await tx.done;
  },
};
