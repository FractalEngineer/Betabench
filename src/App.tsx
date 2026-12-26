import { SweepLibrary, useSweeps } from "./SweepLibrary";
import { startVoltage, lostBattery } from "./sweep";
import {
  chartEfficiency,
  chartPattern,
  MAX_CURVE_RADIUS,
  MeasurementsChart,
  MetricSelector,
  type Metric,
  type TimeRange,
} from "./MeasurementsChart";
import {
  currentScaleFromReading,
  loadUnits,
  voltageScaleFromReading,
  type LoadUnit,
} from "./calibration";
import {
  Fragment,
  lazy,
  memo,
  startTransition,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Activity,
  Box,
  ArrowDownToLine,
  ArrowUpFromLine,
  Cable,
  Check,
  CircleStop,
  Copy,
  FlaskConical,
  Gauge,
  Github,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  Plus,
  Power,
  Radio,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Save,
  Scale,
  Send,
  SlidersHorizontal,
  Sun,
  Terminal,
  Thermometer,
  Trash2,
  Unplug,
  Zap,
} from "lucide-react";
import type { BenchDevice, Profile, Run, Sample } from "./types";
import { CliSession } from "./cli";
import { FcFeatures } from "./FcFeatures";
import { presets, duplicate, duration, validateProfile } from "./profiles";
import { FlightController, SerialLink, Simulator } from "./device";
import { RunController } from "./runner";
import { store, download, csv, exportFilename, validateRun } from "./storage";
import { ProfileEditor as Editor } from "./ProfileEditor";
import { ComboBox } from "./ComboBox";
import { MotorThrottleSlider } from "./MotorThrottleSlider";
import { summarizeRun } from "./summary";
import { COMMAND_HZ } from "./playback";
import {
  DEFAULT_LOG_HZ,
  DEV_MAX_LOG_HZ,
  MIN_LOG_HZ,
  MAX_LOG_HZ,
  LOG_STEP_HZ,
  expectedSampleCount,
  sampleAcquiredMs,
  missedLogRate,
} from "./timing";

const ResourceSetup = lazy(() =>
  import("./ResourceSetup").then((m) => ({ default: m.ResourceSetup })),
);

const fmt = (v: number | undefined, d = 2) =>
  v === undefined || !Number.isFinite(v) ? "—" : v.toFixed(d);
const LIVE_WINDOW_MS = 30000;
const LIVE_LIMIT = 4000;
const DIRECTION_STOP_MS = 250;
// Keep UI work off most command slots while recording.
const RUN_RENDER_INTERVAL_MS = 45;
// The editor can contain hundreds of point controls. Its props remain
// unchanged during playback, so leave it out of telemetry repaints.
const ProfileEditor = memo(Editor);
type CliLine = { kind: "in" | "out" | "error"; text: string };
const CLI_LOG_LIMIT = 600;
// The CLI echoes what we type, so the raw session text is shown as-is, the way a
// terminal does it.
function cliLines(text: string): CliLine[] {
  return text
    .replaceAll("\r", "")
    .split("\n")
    .map((line) => ({ kind: "out" as const, text: line }));
}
export default function App() {
  const [tab, setTab] = useState<
    "bench" | "history" | "sweeps" | "calibration" | "cli"
  >("bench");
  const [profiles, setProfiles] = useState<Profile[]>(presets);
  const [profile, setProfile] = useState<Profile>(structuredClone(presets[0]));
  const [device, setDevice] = useState<BenchDevice>();
  const [selected, setSelected] = useState<number[]>([0]);
  const [notes, setNotes] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState("Ready");
  const [error, setError] = useState("");
  const [sample, setSample] = useState<Partial<Sample>>({});
  const [activeRun, setActiveRun] = useState<Run>();
  const sweeps = useSweeps();
  const [runs, setRuns] = useState<Run[]>([]);
  const [editingRunId, setEditingRunId] = useState<string>();
  const [runNotesDraft, setRunNotesDraft] = useState("");
  const [historyFlashKey, setHistoryFlashKey] = useState(0);
  const [overlays, setOverlays] = useState<string[]>([]);
  const [live, setLive] = useState<Sample[]>([]);
  const [held, setHeld] = useState<Sample[]>();
  const [manual, setManual] = useState<number[]>([]);
  const [motorReversed, setMotorReversed] = useState<boolean[]>([]);
  const [reversingMotor, setReversingMotor] = useState<number>();
  const [cliLog, setCliLog] = useState<CliLine[]>([]);
  const [cliInput, setCliInput] = useState("");
  const [cliHistory, setCliHistory] = useState<string[]>([]);
  const [cliIndex, setCliIndex] = useState(-1);
  const [cliOpen, setCliOpen] = useState(false);
  const [selectedMetrics, setSelectedMetrics] = useState<Metric[]>([
    "throttle",
    "voltage",
    "current",
    "power",
    "thrustG",
    "efficiency",
    "rpm",
    "escTemp",
  ]);
  const [smooth, setSmooth] = useState(() => {
    try {
      const value = Number(localStorage.getItem("betabench-curve-radius") ?? 1);
      return Number.isInteger(value) && value >= 0 && value <= MAX_CURVE_RADIUS
        ? value
        : 0;
    } catch {
      return 0;
    }
  });
  const [liveZoom, setLiveZoom] = useState<TimeRange>();
  const [historyZoom, setHistoryZoom] = useState<TimeRange>();
  const [loadUnit, setLoadUnit] = useState<LoadUnit>(() =>
    (localStorage.getItem("load-unit") as LoadUnit) in loadUnits
      ? (localStorage.getItem("load-unit") as LoadUnit)
      : "g",
  );
  const [theme, setTheme] = useState(
    () => localStorage.getItem("theme") || "dark",
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => localStorage.getItem("sidebar-collapsed") === "true",
  );
  const [logRateHz, setLogRateHz] = useState(() => {
    const saved = Number(localStorage.getItem("log-rate-hz"));
    return saved >= MIN_LOG_HZ &&
      saved <= MAX_LOG_HZ &&
      saved % LOG_STEP_HZ === 0
      ? saved
      : DEFAULT_LOG_HZ;
  });
  const [tareBeforeRun, setTareBeforeRun] = useState(true);
  // Keep experimental values out of the remembered, normal-rate preference.
  const [devRateHz, setDevRateHz] = useState<number>();
  const devMode = devRateHz !== undefined;
  const targetHz = devRateHz ?? logRateHz;
  const [focusSerial, setFocusSerial] = useState(false);
  const [mass, setMass] = useState(100);
  const [massDirty, setMassDirty] = useState(false);
  const [measuredVoltage, setMeasuredVoltage] = useState("");
  const [measuredCurrent, setMeasuredCurrent] = useState("");
  const [meterStatus, setMeterStatus] = useState("");
  const pendingStart = useRef<AbortController | undefined>(undefined);
  const controller = useRef<RunController | undefined>(undefined);
  const deviceRef = useRef<BenchDevice | undefined>(undefined);
  const runningRef = useRef(false);
  const busyRef = useRef(false);
  const liveStart = useRef<number | undefined>(undefined);
  const manualRef = useRef<number[]>([]);
  const reversingMotorRef = useRef<number | undefined>(undefined);
  const manualArmed = useRef(false);
  const manualGeneration = useRef(0);
  const manualChain = useRef<Promise<void>>(Promise.resolve());
  const cliRef = useRef<CliSession | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);
  const selectAllRuns = useRef<HTMLInputElement>(null);
  const renderAt = useRef(0);
  const chartReset = useRef(false);
  const skipRunNotesSave = useRef(false);
  async function refresh() {
    const next = await store.runs();
    setRuns(next);
    return next;
  }
  function beginRunNotesEdit(run: Run) {
    skipRunNotesSave.current = false;
    setRunNotesDraft(run.notes);
    setEditingRunId(run.id);
  }
  async function commitRunNotes(run: Run) {
    if (editingRunId !== run.id) return;
    const notes = runNotesDraft.trim();
    setEditingRunId(undefined);
    if (notes === run.notes) return;
    try {
      await store.updateRunNotes(run.id, notes);
      setRuns((current) =>
        current.map((item) => (item.id === run.id ? { ...item, notes } : item)),
      );
      setStatus("Run notes saved");
    } catch (e) {
      setError(String(e));
      setEditingRunId(run.id);
      setRunNotesDraft(runNotesDraft);
    }
  }
  function changeSmoothing(next: number) {
    setSmooth(next);
    try {
      localStorage.setItem("betabench-curve-radius", String(next));
    } catch {
      /* The chart filter still works when storage is unavailable. */
    }
  }
  useEffect(() => {
    const selected = runs.filter((run) => overlays.includes(run.id)).length;
    if (selectAllRuns.current)
      selectAllRuns.current.indeterminate =
        selected > 0 && selected < runs.length;
  }, [tab, runs, overlays]);
  useEffect(() => {
    setLiveZoom(undefined);
  }, [activeRun?.id, device?.identity.uid]);
  useEffect(() => {
    if (tab !== "history") {
      skipRunNotesSave.current = false;
      setEditingRunId(undefined);
      setRunNotesDraft("");
    }
  }, [tab]);
  useEffect(() => {
    void Promise.all([store.profiles(), store.runs()])
      .then(([p, r]) => {
        setProfiles([
          ...presets,
          ...p.filter((x) => !presets.some((s) => s.id === x.id)),
        ]);
        setRuns(r);
      })
      .catch((e) => setError(`Local storage unavailable: ${e}`));
    return () => {
      pendingStart.current?.abort("Disconnected");
      void deviceRef.current?.close();
    };
  }, []);
  useEffect(() => {
    deviceRef.current = device;
  }, [device]);
  useEffect(() => {
    const unload = () => {
      pendingStart.current?.abort("Page hidden");
      if (controller.current) void controller.current.stop("Page hidden");
      else if (manualArmed.current || manualRef.current.some(Boolean)) {
        setEnabled(false);
        void releaseManual().catch((e) => setError(String(e)));
      }
    };
    const stop = () => {
      if (document.hidden) unload();
    };
    document.addEventListener("visibilitychange", stop);
    window.addEventListener("pagehide", unload);
    return () => {
      document.removeEventListener("visibilitychange", stop);
      window.removeEventListener("pagehide", unload);
    };
  }, []);
  useEffect(() => {
    const values = Array(device?.identity.motorCount ?? 0).fill(0);
    manualRef.current = values;
    setManual(values);
    setMotorReversed(values.map(() => false));
    reversingMotorRef.current = undefined;
    setReversingMotor(undefined);
    setLive([]);
    setHeld(undefined);
    liveStart.current = undefined;
    manualArmed.current = false;
    manualGeneration.current++;
    cliRef.current = undefined;
    setCliOpen(false);
    if (!device) return;
    let cancelled = false;
    const poll = async () => {
      while (!cancelled) {
        if (!runningRef.current && !busyRef.current && !cliRef.current) {
          try {
            const raw = await device.sample();
            if (!cancelled && !runningRef.current) {
              const now = performance.now();
              const { sourceTimeMs, ...s } = raw;
              liveStart.current ??= now;
              const t = now - liveStart.current;
              const sourceTime = (at: number | undefined) =>
                at === undefined
                  ? undefined
                  : Math.max(0, at - liveStart.current!);
              const timed = {
                ...s,
                t,
                batteryTimeMs: sourceTime(sourceTimeMs?.battery),
                motorTelemetryTimeMs: sourceTime(sourceTimeMs?.motorTelemetry),
                hxTimeMs: sourceTime(sourceTimeMs?.hx),
                throttle: Math.max(0, ...manualRef.current),
              };
              setSample(timed);
              setLive((previous) => {
                const next = [...previous, timed];
                const cutoff = t - LIVE_WINDOW_MS;
                let drop = 0;
                while (drop < next.length && next[drop].t < cutoff) drop++;
                if (drop) next.splice(0, drop);
                return next.length > LIVE_LIMIT
                  ? next.slice(next.length - LIVE_LIMIT)
                  : next;
              });
            }
          } catch (e) {
            if (!cancelled) {
              setError(String(e));
              setEnabled(false);
              if (controller.current) await controller.current.stop(String(e));
              else if (device === deviceRef.current)
                await releaseManual().catch(() => {});
              return;
            }
          }
        }
        await new Promise((r) => setTimeout(r, 200));
      }
    };
    void poll();
    return () => {
      cancelled = true;
    };
  }, [device]);
  async function action(fn: () => Promise<void>) {
    setError("");
    setBusy(true);
    busyRef.current = true;
    try {
      await fn();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      busyRef.current = false;
    }
  }
  async function connect(simulated = false) {
    await action(async () => {
      if (deviceRef.current) await deviceRef.current.close();
      setEnabled(false);
      setSample({});
      setMeasuredVoltage("");
      setMeasuredCurrent("");
      setMeterStatus("");
      if (simulated) {
        const d = new Simulator();
        setDevice(d);
        setStatus("Simulator connected");
        return;
      }
      if (!("serial" in navigator))
        throw Error(
          "Web Serial requires desktop Chrome or Edge on HTTPS or localhost",
        );
      const port = await navigator.serial.requestPort();
      const link = new SerialLink(port);
      await link.open();
      const d = new FlightController(link);
      try {
        await d.discover();
      } catch (e) {
        await link.close();
        throw e;
      }
      link.onFault = (e) => {
        pendingStart.current?.abort(e.message);
        setError(e.message);
        setEnabled(false);
        cliRef.current = undefined;
        setCliOpen(false);
        if (controller.current) void controller.current.stop(e.message);
        else if (
          deviceRef.current === d &&
          (manualArmed.current || manualRef.current.some(Boolean))
        ) {
          void releaseManual().catch((error) =>
            setError(
              `${e.message}. Stop unconfirmed. Cut motor power. ${error}`,
            ),
          );
        }
      };
      setDevice(d);
      setStatus("Flight controller connected");
    });
  }
  async function disconnect() {
    pendingStart.current?.abort("Disconnected by user");
    await action(async () => {
      if (cliRef.current) await closeCli();
      if (controller.current)
        await controller.current.stop("Disconnected by user");
      await device?.close();
      setDevice(undefined);
      deviceRef.current = undefined;
      setEnabled(false);
      setSample({});
      setMeterStatus("");
      setStatus("Disconnected");
    });
  }
  async function start() {
    if (!device || !enabled || runningRef.current || cliRef.current) return;
    const pending = new AbortController();
    pendingStart.current = pending;
    controller.current = undefined;
    runningRef.current = true;
    setRunning(true);
    setError("");
    try {
      validateProfile(profile);
      if (manualArmed.current || manualRef.current.some((value) => value > 0))
        await releaseManual();
      pending.signal.throwIfAborted();
      if (tareBeforeRun && device.identity.hx711) {
        setStatus("Taring load cell…");
        await device.tare();
        pending.signal.throwIfAborted();
      }
      // Only now create the run, snapshot calibration and start the countdown.
      pendingStart.current = undefined;
      setTab("bench");
      liveStart.current = undefined;
      manualArmed.current = false;
      chartReset.current = false;
      const c = new RunController(
        device,
        profile,
        selected,
        notes,
        (run, message) => {
          if (
            performance.now() - renderAt.current > RUN_RENDER_INTERVAL_MS ||
            run.state !== "running" ||
            message !== "Running"
          ) {
            renderAt.current = performance.now();
            if (run.samples.length && !chartReset.current) {
              chartReset.current = true;
              setLive([]);
              setHeld(undefined);
            }
            const render = () => {
              setActiveRun(
                run.state === "running"
                  ? { ...run, samples: [...run.samples] }
                  : run,
              );
              setStatus(message);
              setSample(run.samples.at(-1) ?? {});
            };
            if (message === "Running") startTransition(render);
            else render();
          }
          if (run.state !== "running") {
            const justFinished = controller.current === c;
            if (justFinished) controller.current = undefined;
            runningRef.current = false;
            setRunning(false);
            setEnabled(false);
            setHeld(run.samples);
            if (justFinished)
              void refresh()
                .then((savedRuns) => {
                  if (savedRuns.some((saved) => saved.id === run.id))
                    setHistoryFlashKey((value) => value + 1);
                })
                .catch((e) => setError(String(e)));
          }
        },
        targetHz,
      );
      controller.current = c;
      setActiveRun(c.run);
      await c.start();
    } catch (e) {
      pendingStart.current = undefined;
      setStatus(
        pending.signal.aborted ? pending.signal.reason : "Run setup failed",
      );
      runningRef.current = false;
      setRunning(false);
      setEnabled(false);
      if (!pending.signal.aborted) setError(String(e));
    }
  }
  async function stop() {
    if (pendingStart.current) {
      pendingStart.current.abort("Emergency stop");
      setStatus("Emergency stop");
      setEnabled(false);
      await device?.stop().catch((e) => setError(String(e)));
      return;
    }
    if (controller.current) {
      await controller.current.stop("Emergency stop");
      setRuns(await store.runs());
    } else
      await action(async () => {
        setEnabled(false);
        await releaseManual();
        setStatus("Outputs stopped");
      });
  }
  async function saveProfile() {
    await action(async () => {
      const p = presets.some((s) => s.id === profile.id)
        ? duplicate(profile)
        : profile;
      const preset = presets.find((s) => s.id === profile.id);
      if (preset && profile.name !== preset.name) p.name = profile.name;
      await store.saveProfile(p);
      setProfile(p);
      setProfiles([...presets, ...(await store.profiles())]);
      setStatus("Profile saved locally");
    });
  }
  async function importFile(file: File) {
    await action(async () => {
      if (file.size > 50 * 1024 * 1024)
        throw Error("Import must be under 50 MB");
      const value = JSON.parse(await file.text());
      if (Array.isArray(value.samples)) {
        const r = validateRun(value);
        r.id = crypto.randomUUID();
        await store.saveRun(r);
        await refresh();
        setTab("history");
      } else {
        const p = validateProfile(value);
        p.id = crypto.randomUUID();
        await store.saveProfile(p);
        setProfiles([...presets, ...(await store.profiles())]);
        setProfile(p);
        setTab("bench");
      }
      setStatus("Imported successfully");
    });
  }
  // A release invalidates even writes already waiting for begin().
  function queueManual(task: () => Promise<void>) {
    manualChain.current = manualChain.current
      .then(task)
      .catch((e) => setError(String(e)));
    return manualChain.current;
  }
  function setManualMotor(index: number, percent: number) {
    if (!device || !enabled || running) return;
    setError("");
    const target = device;
    const next = manualRef.current.map((value, i) =>
      i === index ? percent : value,
    );
    manualRef.current = next;
    setManual(next);
    const outputs = next.map((value) =>
      value <= 0 ? 1000 : 1001 + Math.round((value * 999) / 100),
    );
    const generation = manualGeneration.current;
    void queueManual(async () => {
      if (
        target !== deviceRef.current ||
        generation !== manualGeneration.current
      )
        return;
      if (!manualArmed.current) {
        await target.begin();
        if (
          target !== deviceRef.current ||
          generation !== manualGeneration.current
        )
          return;
        manualArmed.current = true;
      }
      try {
        await target.motors(outputs);
      } catch (e) {
        if (generation !== manualGeneration.current) return;
        setEnabled(false);
        await releaseManual();
        throw e;
      }
      if (generation !== manualGeneration.current) return;
      setStatus(
        percent > 0
          ? `Manual M${index + 1} at ${percent}%`
          : `Manual M${index + 1} stopped`,
      );
    });
  }
  function reverseMotorDirection(index: number) {
    if (
      !device ||
      !enabled ||
      running ||
      busyRef.current ||
      cliRef.current ||
      reversingMotorRef.current !== undefined
    )
      return;
    setError("");
    const target = device;
    const reversed = !(motorReversed[index] ?? false);
    const hadOutput = manualRef.current.some((value) => value > 0);
    const stopped = manualRef.current.map(() => 0);
    const outputs = stopped.map(() => 1000);
    manualRef.current = stopped;
    setManual(stopped);
    reversingMotorRef.current = index;
    setReversingMotor(index);
    const generation = manualGeneration.current;
    void queueManual(async () => {
      try {
        if (
          target !== deviceRef.current ||
          generation !== manualGeneration.current
        )
          return;
        if (!manualArmed.current) {
          await target.begin();
          if (
            target !== deviceRef.current ||
            generation !== manualGeneration.current
          )
            return;
          manualArmed.current = true;
        }
        await target.motors(outputs);
        if (hadOutput)
          await new Promise((resolve) =>
            setTimeout(resolve, DIRECTION_STOP_MS),
          );
        if (
          target !== deviceRef.current ||
          generation !== manualGeneration.current
        )
          return;
        await target.motorDirection(index, reversed);
        if (
          target !== deviceRef.current ||
          generation !== manualGeneration.current
        )
          return;
        setMotorReversed((current) =>
          current.map((value, motor) => (motor === index ? reversed : value)),
        );
        setStatus(
          `M${index + 1} direction ${reversed ? "reversed" : "normal"}`,
        );
      } catch (e) {
        if (generation !== manualGeneration.current) return;
        setEnabled(false);
        await releaseManual();
        throw e;
      } finally {
        if (generation === manualGeneration.current) {
          reversingMotorRef.current = undefined;
          setReversingMotor(undefined);
        }
      }
    });
  }
  async function releaseManual() {
    manualGeneration.current++;
    manualArmed.current = false;
    reversingMotorRef.current = undefined;
    setReversingMotor(undefined);
    const zeroed = manualRef.current.map(() => 0);
    manualRef.current = zeroed;
    setManual(zeroed);
    const target = deviceRef.current;
    if (target) await target.stop();
  }
  function toggleChart() {
    if (running) return;
    if (held) {
      setHeld(undefined);
      setLive([]);
      liveStart.current = undefined;
      setStatus("Live plotting resumed");
      return;
    }
    setHeld([...live]);
    setStatus("Plot held");
  }
  function appendCli(text: string) {
    const lines = cliLines(text);
    setCliLog((log) => [...log, ...lines].slice(-CLI_LOG_LIMIT));
  }
  async function openCli() {
    if (!device?.transport || cliRef.current || running) return;
    setError("");
    setBusy(true);
    busyRef.current = true;
    try {
      // Motors and the CLI cannot share the port, so release everything first.
      await releaseManual();
      setEnabled(false);
      const session = new CliSession(device.transport);
      const banner = await session.open();
      cliRef.current = session;
      setCliOpen(true);
      appendCli(banner);
      setStatus("CLI open — telemetry paused");
    } catch (e) {
      setCliLog((log) => [
        ...log,
        { kind: "error", text: e instanceof Error ? e.message : String(e) },
      ]);
    } finally {
      setBusy(false);
      busyRef.current = false;
    }
  }
  async function closeCli() {
    const session = cliRef.current;
    if (!session) return;
    setBusy(true);
    busyRef.current = true;
    try {
      appendCli(await session.close());
      setStatus("CLI closed — the FC stays disarmed until it reboots");
    } catch (e) {
      setError(String(e));
    } finally {
      cliRef.current = undefined;
      setCliOpen(false);
      setBusy(false);
      busyRef.current = false;
    }
  }
  async function submitCli(command: string) {
    const session = cliRef.current;
    const line = command.trim();
    if (!session || !line || busy) return;
    setCliInput("");
    setCliHistory((history) =>
      history.at(-1) === line ? history : [...history, line],
    );
    setCliIndex(-1);
    setBusy(true);
    try {
      appendCli(await session.run(line));
      setStatus(`CLI: ${line}`);
    } catch (e) {
      setCliLog((log) => [
        ...log,
        { kind: "error", text: e instanceof Error ? e.message : String(e) },
      ]);
    } finally {
      setBusy(false);
    }
  }
  // Runs CLI work in the open session when there is one, otherwise opens a
  // temporary session and closes it again (which is what stops the FC's CLI).
  async function withCliSession<T>(run: (session: CliSession) => Promise<T>) {
    const transport = device?.transport;
    if (!transport) throw Error("Connect a flight controller first");
    const open = cliRef.current;
    if (open) return run(open);
    setBusy(true);
    busyRef.current = true;
    try {
      await releaseManual();
      setEnabled(false);
      const session = new CliSession(transport);
      await session.open();
      try {
        return await run(session);
      } finally {
        await session.close();
      }
    } finally {
      setBusy(false);
      busyRef.current = false;
    }
  }
  async function readFcResources() {
    return withCliSession((session) => session.run("resource"));
  }
  async function writeResourceCli(commands: string[]) {
    // The CLI's own "save" reboots the FC, which would drop the port mid-flow.
    // Persist with "save noreboot" and let the operator reboot deliberately.
    const lines = commands.map((line) =>
      line.trim() === "save" ? "save noreboot" : line,
    );
    try {
      await withCliSession(async (session) => {
        for (const line of lines) await session.run(line);
      });
      setStatus("HX711 resources written. Reboot the FC to apply them.");
    } catch (e) {
      setError(String(e));
      throw e;
    }
  }
  async function backupFcDiff() {
    try {
      const text = await withCliSession((session) => session.run("diff all"));
      const name = (identity?.name || "flight-controller")
        .replace(/[^a-z0-9_-]+/gi, "-")
        .replace(/^-|-$/g, "");
      download(
        `betabench-${name}-diff-all-${new Date().toISOString().replaceAll(":", "-")}.txt`,
        text,
        "text/plain",
      );
      setStatus("FC configuration backup downloaded");
    } catch (e) {
      setError(String(e));
      throw e;
    }
  }
  async function applyFcSettings(commands: string[]) {
    try {
      await withCliSession(async (session) => {
        await session.saveSettings(commands);
      });
      setStatus("FC settings saved. Reboot the FC to apply.");
    } catch (e) {
      setError(String(e));
      throw e;
    }
  }
  async function rebootFc() {
    if (!device?.reboot || busy || cliRef.current) return;
    if (
      !window.confirm(
        "Reboot the flight controller? The USB connection will drop.",
      )
    )
      return;
    setBusy(true);
    busyRef.current = true;
    try {
      await device.reboot();
      setStatus("Reboot requested — reconnect when the FC is back");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      busyRef.current = false;
    }
    await disconnect();
  }
  const samples = activeRun?.samples ?? [];
  const elapsed = samples.at(-1)?.t ?? 0;
  const estimatedSamples = expectedSampleCount(profile, targetHz);
  // The graph follows live telemetry until a run resets it, then holds the
  // recorded sequence until the user resumes.
  const chartSamples = held ?? (running && samples.length > 0 ? samples : live);
  const rateWarning =
    held !== undefined &&
    activeRun &&
    held === activeRun.samples &&
    missedLogRate(activeRun);
  const rate =
    chartSamples.length > 1
      ? ((chartSamples.length - 1) * 1000) /
        (sampleAcquiredMs(chartSamples.at(-1)!) -
          sampleAcquiredMs(chartSamples[0]))
      : 0;
  const maxGap =
    chartSamples.length > 1
      ? chartSamples
          .slice(1)
          .reduce(
            (gap, s, i) =>
              Math.max(
                gap,
                sampleAcquiredMs(s) - sampleAcquiredMs(chartSamples[i]),
              ),
            0,
          )
      : 0;
  const identity = device?.identity;
  const activeMotorSelection =
    held !== undefined && activeRun ? activeRun.selected : selected;
  const activeMotors = useMemo(
    () => [...activeMotorSelection].sort((a, b) => a - b),
    [activeMotorSelection],
  );
  const selectedMotorTelemetry =
    activeMotors.length > 0 && identity?.motorTelemetrySupported !== false;
  const escLinkDegraded =
    selectedMotorTelemetry &&
    activeMotors.some(
      (motor) => (sample.escTelemetryInvalidPct?.[motor] ?? 0) >= 5000,
    );
  const escValueHeld =
    selectedMotorTelemetry &&
    activeMotors.some(
      (motor) => ((sample.escTelemetryRejected?.[motor] ?? 0) & 3) !== 0,
    );
  const efficiency = chartEfficiency(sample);
  const chartName =
    running || (held !== undefined && activeRun)
      ? identity?.simulated
        ? "Simulator"
        : "Run"
      : "Live";
  const chartNotes =
    (held !== undefined || running ? activeRun?.notes : notes)?.trim() ||
    undefined;
  const liveSeries = useMemo(
    () => [
      {
        id: "live",
        name: chartName,
        notes: chartNotes,
        samples: chartSamples,
        motors: activeMotors,
      },
    ],
    [chartName, chartNotes, chartSamples, activeMotors],
  );
  const selectedRuns = useMemo(
    () =>
      overlays.flatMap((id) => {
        const run = runs.find((r) => r.id === id);
        return run ? [run] : [];
      }),
    [overlays, runs],
  );
  const overlaySeries = useMemo(
    () =>
      selectedRuns.map((run) => ({
        id: run.id,
        name: `${run.profile.name} ${new Date(run.startedAt).toLocaleTimeString()}`,
        notes: run.notes.trim() || undefined,
        samples: run.samples,
        motors: [...run.selected].sort((a, b) => a - b),
      })),
    [selectedRuns],
  );
  const overlayMotorTelemetry = overlaySeries.some((s) => s.motors.length > 0);
  const allRunsSelected =
    runs.length > 0 && selectedRuns.length === runs.length;
  const voltageMeter =
    identity?.voltageSource === 1 ? device?.meterSettings?.voltage : undefined;
  const currentMeter =
    identity?.currentSource === 1 || identity?.currentSource === 2
      ? device?.meterSettings?.current
      : undefined;
  let nextVoltageScale: number | undefined;
  let voltageScaleError = "";
  if (voltageMeter && measuredVoltage.trim() && sample.voltage !== undefined)
    try {
      nextVoltageScale = voltageScaleFromReading(
        voltageMeter.scale,
        Number(measuredVoltage),
        sample.voltage,
      );
    } catch (e) {
      voltageScaleError = e instanceof Error ? e.message : String(e);
    }
  let nextCurrentScale: number | undefined;
  let currentScaleError = "";
  if (currentMeter && measuredCurrent.trim() && sample.current !== undefined)
    try {
      // ADC offsets are stored in mA; virtual-current offsets are centiamps.
      const currentOffset =
        currentMeter.source === "virtual"
          ? currentMeter.offset * 10
          : currentMeter.offset;
      nextCurrentScale = currentScaleFromReading(
        currentMeter.scale,
        Number(measuredCurrent),
        sample.current,
        currentOffset,
      );
    } catch (e) {
      currentScaleError = e instanceof Error ? e.message : String(e);
    }
  async function applyVoltageScale() {
    if (!device || nextVoltageScale === undefined) return;
    setMeterStatus("");
    await action(async () => {
      await device.setVoltageScale(nextVoltageScale!);
      setSample(await device.sample());
      setMeterStatus(`Voltage scale saved: ${nextVoltageScale}`);
    });
  }
  async function applyCurrentScale() {
    if (!device || nextCurrentScale === undefined) return;
    setMeterStatus("");
    await action(async () => {
      await device.setCurrentScale(nextCurrentScale!);
      setSample(await device.sample());
      setMeterStatus(`Current scale saved: ${nextCurrentScale}`);
    });
  }
  // Anything that talks to the FC has to wait for an open CLI session to close.
  const fcLocked = busy || cliOpen;
  const canConfigure =
    !running && !fcLocked && !enabled && Boolean(device?.transport);
  function switchTab(value: typeof tab) {
    setFocusSerial(false);
    setTab(value);
    if (value === "history" && !runningRef.current)
      void refresh().catch((e) => setError(String(e)));
  }
  function serialHint(run: Run) {
    const planned = expectedSampleCount(run.profile, run.sampleRateHz!);
    return (
      <span className="rate-hint">
        {run.samples.length < planned
          ? `Recorded ${run.samples.length} of ${planned} samples at the ${run.sampleRateHz} Hz target.`
          : `${run.sampleRateHz} Hz logging target missed.`}{" "}
        <button
          type="button"
          onClick={() => {
            switchTab("calibration");
            setFocusSerial(true);
          }}
        >
          Raise the serial task rate to 500 Hz in Calibration if lower
        </button>
        . Already at 500 Hz or higher? Check USB latency and browser load.
      </span>
    );
  }
  function captureWarnings(run: Run) {
    const lost = run.samples.filter(
      (s) => s.reportedCurrent !== undefined && lostBattery(s),
    );
    if (!lost.length) return null;
    return (
      <span className="rate-hint">
        FC lost battery detection at {(lost[0].t / 1000).toFixed(2)} s. Current
        and power unavailable for {lost.length} samples. Check VBat detection
        thresholds and supply sag or rebound.
      </span>
    );
  }
  const stat = (
    title: string,
    value: number | undefined,
    unit: string,
    icon: React.ReactNode,
    d = 2,
  ) => (
    <div className="stat">
      <div className="stat-label">
        {icon}
        {title}
      </div>
      <div className="stat-value">
        {fmt(value, d)}
        <small>{unit}</small>
      </div>
    </div>
  );

  const devButton = (
    <button
      type="button"
      aria-label="Dev mode"
      aria-pressed={devMode}
      className={devMode ? "primary" : ""}
      title="Unlock experimental logging up to 100 Hz for this session"
      disabled={running}
      onClick={() => setDevRateHz(devMode ? undefined : logRateHz)}
    >
      <FlaskConical size={15} /> Dev mode {devMode ? "on" : "off"}
    </button>
  );
  return (
    <div className="app-shell" data-theme={theme}>
      <aside className={`sidebar${sidebarCollapsed ? " collapsed" : ""}`}>
        <div className="sidebar-head">
          <a
            className="brand"
            href={import.meta.env.BASE_URL}
            aria-label="BetaBench home"
            title="BetaBench home"
          >
            <img
              className="brand-wordmark"
              src={
                sidebarCollapsed
                  ? `${import.meta.env.BASE_URL}brand/betabench-icon.svg`
                  : `${import.meta.env.BASE_URL}brand/betabench-wordmark${theme === "light" ? "-light" : ""}.svg`
              }
              alt="BetaBench"
              width={sidebarCollapsed ? 34 : 156}
              height="34"
            />
          </a>
          <button
            className="sidebar-toggle icon"
            aria-label={
              sidebarCollapsed ? "Expand side menu" : "Collapse side menu"
            }
            title={sidebarCollapsed ? "Expand side menu" : "Collapse side menu"}
            onClick={() => {
              const next = !sidebarCollapsed;
              setSidebarCollapsed(next);
              localStorage.setItem("sidebar-collapsed", String(next));
            }}
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen size={17} />
            ) : (
              <PanelLeftClose size={17} />
            )}
          </button>
        </div>
        <nav aria-label="Main navigation">
          {(
            [
              ["bench", "Test bench", <SlidersHorizontal size={17} />],
              ["history", "Run history", <Activity size={17} />],
              ["sweeps", "3D charts", <Box size={17} />],
              ["calibration", "Calibration", <Scale size={17} />],
              ["cli", "CLI", <Terminal size={17} />],
            ] as const
          ).map(([key, label, icon]) => (
            <button
              key={`${key}-${key === "history" ? historyFlashKey : 0}`}
              className={`${tab === key ? "nav-active" : ""}${
                key === "history" && historyFlashKey
                  ? " history-save-flash"
                  : ""
              }`.trim()}
              onClick={() => switchTab(key)}
              aria-label={label}
              title={sidebarCollapsed ? label : undefined}
            >
              {icon}
              <span className="nav-label">{label}</span>
              {key === "sweeps" && (
                <span className="count">{sweeps.entries.length}</span>
              )}
              {key === "history" && (
                <span className="count">{runs.length}</span>
              )}
            </button>
          ))}
        </nav>
        <footer className="sidebar-footer">
          <a
            className="companion-link"
            href="https://fractalengineer.github.io/CrowdBench/"
            target="_blank"
            rel="noreferrer"
            aria-label="View and Publish on CrowdBench (opens in a new tab)"
            title="View and Publish on CrowdBench (opens in a new tab)"
          >
            <span>View and Publish on</span>
            <img
              src={`${import.meta.env.BASE_URL}brand/crowdbench-${sidebarCollapsed ? "icon" : theme === "light" ? "wordmark-light" : "wordmark"}.svg`}
              alt="CrowdBench"
            />
          </a>
          <a
            className="source-link"
            href="https://github.com/FractalEngineer/Betabench"
            target="_blank"
            rel="noreferrer"
            aria-label="View BetaBench source on GitHub"
            title="View source on GitHub"
          >
            <Github size={19} aria-hidden="true" />
          </a>
        </footer>
      </aside>
      <main>
        <header className="topbar">
          <div className="topbar-title">
            <h1>
              {tab === "bench"
                ? "Test bench"
                : tab === "history"
                  ? "Run history"
                  : tab === "sweeps"
                    ? "3D charts"
                    : tab === "calibration"
                      ? "Calibration"
                      : "Betaflight CLI"}
            </h1>
            {tab === "calibration" && devButton}
          </div>
          <div className="actions">
            <span className="pill">
              {device
                ? identity?.simulated
                  ? "Simulator"
                  : "Connected"
                : "Disconnected"}
            </span>
            <button
              className="icon"
              aria-label={theme === "dark" ? "Light theme" : "Dark theme"}
              title={
                theme === "dark"
                  ? "Switch to light theme"
                  : "Switch to dark theme"
              }
              onClick={() => {
                const next = theme === "dark" ? "light" : "dark";
                setTheme(next);
                localStorage.setItem("theme", next);
              }}
            >
              {theme === "dark" ? (
                <Sun size={17} aria-hidden="true" />
              ) : (
                <Moon size={17} aria-hidden="true" />
              )}
            </button>
          </div>
        </header>
        <div className="content">
          {error && (
            <div className="notice error" role="alert">
              {error}
              <button onClick={() => setError("")} aria-label="Dismiss error">
                ×
              </button>
            </div>
          )}
          <section className="connection panel">
            <Cable size={20} />
            <div className="connection-details">
              <strong>{device ? identity?.name : "Flight controller"}</strong>
              <span>
                {device
                  ? `Betaflight ${identity?.version} · MSP ${identity?.api} · ${identity?.motorCount} motors${identity?.hx711 ? " · HX711" : ""}`
                  : "USB MSP · Chrome / Edge"}
              </span>
            </div>
            <div className="actions">
              {device ? (
                <button
                  disabled={busy || running}
                  onClick={() => void disconnect()}
                >
                  <Unplug size={14} /> Disconnect
                </button>
              ) : (
                <>
                  <button disabled={busy} onClick={() => void connect(true)}>
                    <FlaskConical size={14} /> Try simulator
                  </button>
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() => void connect()}
                  >
                    <Plus size={14} /> Connect FC
                  </button>
                </>
              )}
            </div>
          </section>
          {device && !identity?.simulated && !identity?.usbMotorKill && (
            <div className="notice warning">
              Motor outputs can stay active if the USB connection drops. Keep a
              physical power cutoff available.
            </div>
          )}
          {cliOpen && (
            <div className="notice warning">
              Flight controller CLI is open. Telemetry and motor commands are
              paused until you close the session.
            </div>
          )}
          {tab === "bench" && (
            <>
              <div className="bench-grid">
                <section className="panel profile-panel">
                  <div className="section-heading">
                    <h2>Throttle profile</h2>
                    <span>{(duration(profile) / 1000).toFixed(2)} s</span>
                  </div>
                  <div className="profile-toolbar">
                    <ComboBox
                      label="Throttle profile"
                      value={profile.name}
                      selectedId={profile.id}
                      options={profiles.map((p) => ({
                        id: p.id,
                        label: p.name,
                      }))}
                      editable
                      disabled={running}
                      onChange={(name) => setProfile({ ...profile, name })}
                      onSelect={(id) =>
                        setProfile(
                          structuredClone(profiles.find((p) => p.id === id)!),
                        )
                      }
                    />
                    <button
                      className="icon"
                      aria-label="Duplicate profile"
                      disabled={running}
                      onClick={() => setProfile(duplicate(profile))}
                    >
                      <Copy size={15} />
                    </button>
                    <button
                      disabled={running || busy}
                      onClick={() => void saveProfile()}
                    >
                      <Save size={14} /> Save
                    </button>
                    <button
                      className="icon"
                      aria-label="Export profile"
                      onClick={() =>
                        download(
                          `${profile.name}.json`,
                          JSON.stringify(profile, null, 2),
                        )
                      }
                    >
                      <ArrowDownToLine size={16} />
                    </button>
                    <button
                      className="icon"
                      aria-label="Import profile or run"
                      disabled={running || busy}
                      onClick={() => input.current?.click()}
                    >
                      <ArrowUpFromLine size={16} />
                    </button>
                  </div>
                  <ProfileEditor
                    profile={profile}
                    onChange={setProfile}
                    disabled={running}
                  />
                </section>
                <section className="panel setup-panel">
                  <div className="section-heading">
                    <h2>Run setup</h2>
                    {devButton}
                  </div>
                  <label className="field-label">Motor outputs</label>
                  <div className="motor-buttons">
                    {Array.from(
                      { length: identity?.motorCount ?? 4 },
                      (_, i) => (
                        <button
                          key={i}
                          disabled={running}
                          aria-pressed={selected.includes(i)}
                          className={selected.includes(i) ? "selected" : ""}
                          onClick={() =>
                            setSelected(
                              selected.includes(i)
                                ? selected.filter((n) => n !== i)
                                : [...selected, i],
                            )
                          }
                        >
                          M{i + 1}
                          {selected.includes(i) && <Check size={12} />}
                        </button>
                      ),
                    )}
                  </div>
                  <label className="log-rate-control">
                    <span>
                      <span className="log-rate-reading">
                        Log rate:{" "}
                        <output>
                          {targetHz}Hz / {Number((1000 / targetHz).toFixed(2))}{" "}
                          ms
                        </output>
                      </span>
                      <small data-testid="log-sample-count">
                        {estimatedSamples.toLocaleString()} samples
                      </small>
                    </span>
                    <input
                      type="range"
                      min={MIN_LOG_HZ}
                      max={devMode ? DEV_MAX_LOG_HZ : MAX_LOG_HZ}
                      step={LOG_STEP_HZ}
                      value={targetHz}
                      disabled={running}
                      aria-label="Log rate"
                      onChange={(event) => {
                        const rate = Number(event.target.value);
                        if (devMode) return setDevRateHz(rate);
                        setLogRateHz(rate);
                        localStorage.setItem("log-rate-hz", String(rate));
                      }}
                    />
                  </label>
                  {devMode && (
                    <p className="subtle">
                      Dev mode · 5–100 Hz for this session. Betaflight updates
                      current at 50 Hz, so higher rates can repeat readings.
                    </p>
                  )}
                  <label className="field-label" htmlFor="notes">
                    Notes
                  </label>
                  <textarea
                    id="notes"
                    rows={3}
                    disabled={running}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Motor, ESC, propeller, battery"
                  />
                  <div className="setup-checks">
                    {identity?.hx711 && (
                      <label className="enable-check">
                        <input
                          type="checkbox"
                          aria-label="Tare load cell before run"
                          checked={tareBeforeRun}
                          disabled={running || fcLocked}
                          onChange={(e) => setTareBeforeRun(e.target.checked)}
                        />
                        <span>Tare load cell before run</span>
                      </label>
                    )}
                    <label className="enable-check">
                      <input
                        type="checkbox"
                        checked={enabled}
                        disabled={!device || running || fcLocked}
                        onChange={(e) => {
                          setEnabled(e.target.checked);
                          if (!e.target.checked)
                            void releaseManual().catch((e) =>
                              setError(String(e)),
                            );
                        }}
                      />
                      <span>Bench is secured and ready.</span>
                    </label>
                  </div>
                  <button
                    className="primary run-button"
                    disabled={
                      !device ||
                      !enabled ||
                      !selected.length ||
                      running ||
                      fcLocked
                    }
                    onClick={() => void start()}
                  >
                    <Play size={14} /> Run profile
                  </button>
                  <button
                    className="stop-button"
                    disabled={!device}
                    onClick={() => void stop()}
                  >
                    <CircleStop size={16} /> STOP ALL MOTORS
                  </button>
                  <p className="subtle">
                    Web Worker · {COMMAND_HZ} Hz{" · "}
                    Selected motors share the curve. Other outputs stay stopped.
                  </p>
                  <p className="subtle">
                    Hiding this page or losing telemetry aborts the test.
                  </p>
                </section>
              </div>
              <section className="panel manual-panel">
                <div className="section-heading">
                  <h2>Manual motor test</h2>
                  <span>
                    {!device
                      ? "Connect a flight controller"
                      : enabled
                        ? "Sliders drive the motors directly"
                        : "Enable outputs to drive the motors"}
                  </span>
                </div>
                {device ? (
                  <div className="motor-sliders">
                    {manual.map((value, i) => (
                      <MotorThrottleSlider
                        key={i}
                        motor={i}
                        value={value}
                        disabled={!enabled || running}
                        onChange={(next) => void setManualMotor(i, next)}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="subtle">
                    Connect a flight controller to drive individual motors.
                  </p>
                )}
              </section>
              <section className="panel telemetry-panel">
                <div className="section-heading">
                  <h2>Measurements</h2>
                  <span className="pill">
                    {running
                      ? status === "Taring load cell…"
                        ? "TARING"
                        : status === "Running"
                          ? "● RECORDING"
                          : status.startsWith("Starting")
                            ? "COUNTDOWN"
                            : "STOPPING"
                      : "LIVE VIEW"}
                  </span>
                  {escLinkDegraded ? (
                    <span
                      className="pill warn"
                      title="Betaflight reports at least 50% invalid DShot telemetry packets. RPM and ESC temperature are held at their last accepted values."
                    >
                      ESC TLM DEGRADED
                    </span>
                  ) : (
                    escValueHeld && (
                      <span
                        className="pill warn"
                        title="An implausible isolated RPM or ESC temperature value was rejected and replaced with the last accepted value."
                      >
                        ESC TLM HELD
                      </span>
                    )
                  )}
                  <span
                    className="telemetry-rate"
                    title="Achieved sample rate and longest interval between consecutive samples in the displayed trace. In live view this is the polling rate; during a run it is the actual logging rate. A gap above the expected period means a sample was delayed or missed."
                  >
                    <span className={rateWarning ? "rate-low" : undefined}>
                      {chartSamples.length > 1 ? rate.toFixed(1) : "—"} Hz
                    </span>{" "}
                    telemetry · longest gap{" "}
                    {chartSamples.length > 1 ? maxGap.toFixed(0) : "—"} ms
                    {rateWarning && serialHint(activeRun!)}
                    {activeRun &&
                      held === activeRun.samples &&
                      captureWarnings(activeRun)}
                    {running &&
                      sample.reportedCurrent !== undefined &&
                      sample.cellCount === 0 && (
                        <span className="rate-hint">
                          FC reports no battery. Current unavailable.
                        </span>
                      )}
                  </span>
                </div>
                <div
                  className={`stats${selectedMotorTelemetry ? " motor-telemetry" : ""}`}
                >
                  {stat(
                    "Throttle",
                    sample.throttle ?? 0,
                    "%",
                    <SlidersHorizontal size={13} />,
                    1,
                  )}
                  {stat("Voltage", sample.voltage, "V", <Zap size={13} />)}
                  {stat("Current", sample.current, "A", <Activity size={13} />)}
                  {stat("Power", sample.power, "W", <Gauge size={13} />)}
                  {stat(
                    "Thrust",
                    sample.thrustG === undefined
                      ? undefined
                      : sample.thrustG * loadUnits[loadUnit].factor,
                    loadUnit,
                    <Scale size={13} />,
                    2,
                  )}
                  {stat("Efficiency", efficiency, "g/W", <Radio size={13} />)}
                  {selectedMotorTelemetry &&
                    activeMotors.map((motor) => {
                      const suffix =
                        activeMotors.length > 1 ? ` ${motor + 1}` : "";
                      return (
                        <Fragment key={motor}>
                          {stat(
                            `RPM${suffix}`,
                            sample.rpm?.[motor] === undefined
                              ? undefined
                              : sample.rpm[motor] / 1000,
                            "kRPM",
                            <RotateCw size={13} />,
                            2,
                          )}
                          {stat(
                            `ESC temp${suffix}`,
                            sample.escTemperature?.[motor] ?? undefined,
                            "°C",
                            <Thermometer size={13} />,
                            0,
                          )}
                        </Fragment>
                      );
                    })}
                </div>
                <div className="chart-toolbar">
                  <MetricSelector
                    selected={selectedMetrics}
                    onChange={setSelectedMetrics}
                    unit={loadUnit}
                    showMotorTelemetry={selectedMotorTelemetry}
                    smooth={smooth}
                    onSmoothChange={changeSmoothing}
                    zoomed={!!liveZoom}
                    onResetZoom={() => setLiveZoom(undefined)}
                  />
                  <div className="chart-control">
                    <span className="chart-state">
                      {running && status === "Running"
                        ? "REC"
                        : held
                          ? "HOLD"
                          : "LIVE"}
                    </span>
                    <button
                      className="icon"
                      disabled={running}
                      aria-pressed={held !== undefined}
                      aria-label={held ? "Run the plot" : "Stop the plot"}
                      title={
                        running
                          ? "The plot follows the active run"
                          : held
                            ? "Resume live plotting and clear the held trace"
                            : "Freeze the plot; the motors keep their values"
                      }
                      onClick={toggleChart}
                    >
                      {held ? <Play size={15} /> : <Pause size={15} />}
                      {held ? "Run" : "Stop"}
                    </button>
                  </div>
                </div>
                <MeasurementsChart
                  key={theme}
                  series={liveSeries}
                  selected={selectedMetrics}
                  unit={loadUnit}
                  live={running && held === undefined}
                  smooth={smooth}
                  zoom={liveZoom}
                  onZoomChange={setLiveZoom}
                  resetKey={`${activeRun?.id ?? "live"}:${
                    running ? "rec" : "idle"
                  }:${held ? "held" : "live"}`}
                />
                <div className="telemetry-footer">
                  <span>{status}</span>
                  <span>{(elapsed / 1000).toFixed(2)} s</span>
                  {activeRun && (
                    <div className="actions">
                      <button
                        disabled={running}
                        onClick={() =>
                          download(
                            `${activeRun.id}.csv`,
                            csv(activeRun),
                            "text/csv",
                          )
                        }
                      >
                        CSV
                      </button>
                      <button
                        disabled={running}
                        onClick={() =>
                          download(
                            `${activeRun.id}.json`,
                            JSON.stringify(activeRun),
                          )
                        }
                      >
                        JSON
                      </button>
                    </div>
                  )}
                </div>
                <p className="subtle">
                  Current and thrust are totals for all selected motors. FC
                  current includes board consumption.
                </p>
              </section>
            </>
          )}
          {tab === "history" && (
            <section className="panel history-panel">
              <div className="section-heading">
                <h2>Saved runs</h2>
                <div className="actions">
                  <button
                    disabled={!selectedRuns.length}
                    onClick={() =>
                      selectedRuns.forEach((run) =>
                        download(
                          exportFilename(run, "csv"),
                          csv(run),
                          "text/csv",
                        ),
                      )
                    }
                  >
                    <ArrowDownToLine size={14} /> Download selected CSV
                  </button>
                  <button
                    disabled={!selectedRuns.length}
                    onClick={() =>
                      selectedRuns.forEach((run) =>
                        download(
                          exportFilename(run, "json"),
                          JSON.stringify(run),
                        ),
                      )
                    }
                  >
                    <ArrowDownToLine size={14} /> Download selected JSON
                  </button>
                  <button
                    disabled={running || busy}
                    onClick={() => input.current?.click()}
                  >
                    <ArrowUpFromLine size={14} /> Import JSON
                  </button>
                </div>
              </div>
              {!runs.length ? (
                <p>No saved runs.</p>
              ) : (
                <>
                  <div className="history-comparison">
                    <div className="section-heading">
                      <h2>Run comparison</h2>
                      <span>
                        {overlays.length
                          ? `${overlays.length} selected`
                          : "Select runs below"}
                      </span>
                    </div>
                    <MetricSelector
                      selected={selectedMetrics}
                      onChange={setSelectedMetrics}
                      unit={loadUnit}
                      showMotorTelemetry={overlayMotorTelemetry}
                      smooth={smooth}
                      onSmoothChange={changeSmoothing}
                      zoomed={!!historyZoom}
                      onResetZoom={() => setHistoryZoom(undefined)}
                    />
                    <div className="history-comparison-chart">
                      {overlaySeries.length > 0 ? (
                        <MeasurementsChart
                          key={theme}
                          series={overlaySeries}
                          selected={selectedMetrics}
                          unit={loadUnit}
                          smooth={smooth}
                          zoom={historyZoom}
                          onZoomChange={setHistoryZoom}
                        />
                      ) : (
                        <div className="empty-chart">
                          Select saved runs below to compare them here.
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="actions library-selection">
                    <label
                      className="topbar-select"
                      title="Select or clear all saved runs for comparison, 3D charts and download"
                    >
                      <input
                        ref={selectAllRuns}
                        type="checkbox"
                        aria-label="Select all saved runs"
                        disabled={!runs.length}
                        checked={allRunsSelected}
                        onChange={(event) =>
                          setOverlays(
                            event.target.checked
                              ? runs.map((run) => run.id)
                              : [],
                          )
                        }
                      />
                      <span>
                        {allRunsSelected ? "Unselect all" : "Select all"} (
                        {selectedRuns.length}/{runs.length})
                      </span>
                    </label>
                    <button
                      disabled={
                        running ||
                        busy ||
                        sweeps.busy ||
                        selectedRuns.length < 3
                      }
                      title="Select at least three complete runs at different starting voltages"
                      onClick={() =>
                        void sweeps.create(selectedRuns, () =>
                          switchTab("sweeps"),
                        )
                      }
                    >
                      <Box size={16} /> Make 3D VBat chart
                    </button>
                    {selectedRuns.length < 3 && (
                      <small>Select at least 3 runs</small>
                    )}
                    {sweeps.error && <span role="alert">{sweeps.error}</span>}
                  </div>
                  <div className="run-list">
                    {runs.map((r) => {
                      const overlayIndex = overlays.indexOf(r.id);
                      const overlaySelected = overlayIndex >= 0;
                      const pattern = chartPattern(overlayIndex);
                      const summary = summarizeRun(r);
                      const held = summary.basis === "held";
                      const displayThrust =
                        summary.thrustG === undefined
                          ? undefined
                          : summary.thrustG * loadUnits[loadUnit].factor;
                      return (
                        <article
                          className={`run-row${
                            overlaySelected
                              ? ` overlay-selected overlay-${pattern.label}`
                              : ""
                          }`}
                          key={r.id}
                        >
                          <input
                            aria-label={`Overlay ${r.profile.name} ${r.startedAt}`}
                            type="checkbox"
                            checked={overlaySelected}
                            onChange={(e) =>
                              setOverlays((current) =>
                                e.target.checked
                                  ? current.includes(r.id)
                                    ? current
                                    : [...current, r.id]
                                  : current.filter((id) => id !== r.id),
                              )
                            }
                          />
                          <div>
                            <strong>
                              {overlaySelected && (
                                <span
                                  className={`overlay-order order-${pattern.label}`}
                                  title={`Selected ${overlayIndex + 1} for comparison (${pattern.label} line)`}
                                >
                                  #{overlayIndex + 1} {pattern.label}
                                </span>
                              )}
                              {r.profile.name}
                              {r.identity.simulated && (
                                <span className="pill">SIM</span>
                              )}
                            </strong>
                            <p>
                              {new Date(r.startedAt).toLocaleString()} · M
                              {r.selected.map((n) => n + 1).join(", M")} ·{" "}
                              {startVoltage(r)?.toFixed(2) ?? "—"} V start ·{" "}
                              {r.samples.length} samples
                              {r.achievedSampleRateHz !== undefined ? (
                                <>
                                  {" "}
                                  ·{" "}
                                  <span
                                    className={
                                      missedLogRate(r) ? "rate-low" : undefined
                                    }
                                  >
                                    {r.achievedSampleRateHz.toFixed(1)} Hz
                                    achieved
                                  </span>
                                </>
                              ) : r.sampleRateHz ? (
                                ` · ${r.sampleRateHz} Hz target`
                              ) : (
                                ""
                              )}
                              {r.playback &&
                                ` · Worker ${r.playback.commandHz} Hz target · ${r.playback.commandCount}/${expectedSampleCount(r.profile, r.playback.commandHz)} commands`}
                              {missedLogRate(r) && serialHint(r)}
                              {captureWarnings(r)}
                            </p>
                            <small className="run-notes-line">
                              {editingRunId === r.id ? (
                                <textarea
                                  className="run-notes-input"
                                  aria-label="Run notes"
                                  rows={1}
                                  autoFocus
                                  value={runNotesDraft}
                                  onChange={(event) =>
                                    setRunNotesDraft(event.target.value)
                                  }
                                  onFocus={(event) =>
                                    event.currentTarget.setSelectionRange(
                                      event.currentTarget.value.length,
                                      event.currentTarget.value.length,
                                    )
                                  }
                                  onKeyDown={(event) => {
                                    if (event.key === "Escape") {
                                      event.preventDefault();
                                      skipRunNotesSave.current = true;
                                      setEditingRunId(undefined);
                                    } else if (
                                      event.key === "Enter" &&
                                      !event.shiftKey
                                    ) {
                                      event.preventDefault();
                                      event.currentTarget.blur();
                                    }
                                  }}
                                  onBlur={() => {
                                    if (skipRunNotesSave.current) {
                                      skipRunNotesSave.current = false;
                                      return;
                                    }
                                    void commitRunNotes(r);
                                  }}
                                />
                              ) : (
                                <button
                                  type="button"
                                  className="run-notes-trigger"
                                  aria-label="Edit run notes"
                                  disabled={running}
                                  onClick={() => beginRunNotesEdit(r)}
                                >
                                  {r.notes.trim() || "Add notes"}
                                </button>
                              )}
                              {" · "}
                              <span>
                                {!r.notes.trim()
                                  ? `${r.identity.name} · ${r.reason}`
                                  : r.reason}
                              </span>
                            </small>
                            <dl
                              className="run-summary"
                              aria-label={
                                held
                                  ? "Measurements at the last full-throttle hold"
                                  : "Measurements at maximum thrust"
                              }
                              title={
                                held
                                  ? "Averaged over +/-100 ms around the midpoint of the last full-throttle hold"
                                  : "Current, power and efficiency sampled at peak measured thrust"
                              }
                            >
                              <div>
                                <dt>
                                  {held ? "Sustained thrust" : "Max thrust"}
                                </dt>
                                <dd>
                                  {displayThrust === undefined
                                    ? "—"
                                    : `${fmt(displayThrust)} ${loadUnit}`}
                                </dd>
                              </div>
                              <div>
                                <dt>
                                  {held ? "Current @ hold" : "Current @ max"}
                                </dt>
                                <dd>
                                  {summary.current === undefined
                                    ? "—"
                                    : `${fmt(summary.current)} A`}
                                </dd>
                              </div>
                              <div>
                                <dt>{held ? "Power @ hold" : "Power @ max"}</dt>
                                <dd>
                                  {summary.power === undefined
                                    ? "—"
                                    : `${fmt(summary.power)} W`}
                                </dd>
                              </div>
                              <div>
                                <dt>
                                  {held
                                    ? "Efficiency @ hold"
                                    : "Efficiency @ max"}
                                </dt>
                                <dd>
                                  {summary.efficiency === undefined
                                    ? "—"
                                    : `${fmt(summary.efficiency)} g/W`}
                                </dd>
                              </div>
                            </dl>
                          </div>
                          <span className={"state state-" + r.state}>
                            {r.state}
                          </span>
                          <div className="actions">
                            <button
                              onClick={() =>
                                download(
                                  exportFilename(r, "csv"),
                                  csv(r),
                                  "text/csv",
                                )
                              }
                            >
                              CSV
                            </button>
                            <button
                              onClick={() =>
                                download(
                                  exportFilename(r, "json"),
                                  JSON.stringify(r),
                                )
                              }
                            >
                              JSON
                            </button>
                            <button
                              className="icon"
                              aria-label={`Delete run ${r.id}`}
                              disabled={running}
                              onClick={() =>
                                void action(async () => {
                                  await store.deleteRun(r.id);
                                  setOverlays((current) =>
                                    current.filter((id) => id !== r.id),
                                  );
                                  await refresh();
                                })
                              }
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </>
              )}
            </section>
          )}
          {tab === "sweeps" && (
            <SweepLibrary
              library={sweeps}
              unit={loadUnit}
              theme={theme}
              disabled={running || busy}
              goToRuns={() => switchTab("history")}
            />
          )}
          {tab === "calibration" && (
            <div className="loadcell-grid">
              <section className="panel">
                <div className="section-heading">
                  <h2>Load cell</h2>
                  <label>
                    Units{" "}
                    <select
                      aria-label="Load cell units"
                      value={loadUnit}
                      onChange={(e) => {
                        const unit = e.target.value as LoadUnit;
                        setLoadUnit(unit);
                        localStorage.setItem("load-unit", unit);
                      }}
                    >
                      {Object.keys(loadUnits).map((u) => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="loadcell-reading">
                  {fmt(
                    sample.thrustG === undefined
                      ? undefined
                      : sample.thrustG * loadUnits[loadUnit].factor,
                    3,
                  )}{" "}
                  <span>{loadUnit}</span>
                </div>
                <p className="subtle">
                  {sample.hxValid
                    ? "Fresh measurement"
                    : identity?.hx711
                      ? !((sample.hxStatus ?? 0) & 1)
                        ? "HX711 pins are not configured. Check the resource assignment and reboot."
                        : sample.hxAgeMs === 0xffffffff
                          ? "HX711 configured, but no conversion received. Check SCK/DOUT wiring and pin assignment."
                          : "Waiting for valid samples and calibration"
                      : "Requires USE_HX711 firmware"}
                </p>
                <div className="calibration-steps">
                  <div>
                    <div>
                      <h3>Tare</h3>
                      <p>Remove the load and let the stand settle.</p>
                    </div>
                    <button
                      disabled={!identity?.hx711 || running || fcLocked}
                      onClick={() =>
                        void action(async () => {
                          await device!.tare();
                          await device!.saveCalibration();
                          setSample(await device!.sample());
                          setStatus("Tare complete and saved");
                        })
                      }
                    >
                      Tare
                    </button>
                  </div>
                  <div>
                    <div>
                      <h3>Known load</h3>
                      <label className="mass-input">
                        <input
                          aria-label="Known calibration load"
                          type="number"
                          min="0.001"
                          step="any"
                          value={Number(
                            (mass * loadUnits[loadUnit].factor).toPrecision(8),
                          )}
                          disabled={running || fcLocked}
                          onChange={(e) => {
                            setMass(
                              Number(e.target.value) /
                                loadUnits[loadUnit].factor,
                            );
                            setMassDirty(true);
                          }}
                        />{" "}
                        {loadUnit}
                      </label>
                    </div>
                    <button
                      className={massDirty ? "primary" : ""}
                      disabled={
                        !identity?.hx711 || running || fcLocked || mass <= 0
                      }
                      onClick={() =>
                        void action(async () => {
                          await device!.calibrate(mass);
                          await device!.saveCalibration();
                          setSample(await device!.sample());
                          setMassDirty(false);
                          setStatus("Calibration complete and saved");
                        })
                      }
                    >
                      Calibrate
                    </button>
                  </div>
                </div>
                <dl className="calibration-info">
                  <div>
                    <dt>Raw counts</dt>
                    <dd>{sample.raw ?? "—"}</dd>
                  </div>
                  <div>
                    <dt>Counts / gram</dt>
                    <dd>{fmt(device?.calibration?.countsPerGram, 3)}</dd>
                  </div>
                  <div>
                    <dt>Offset</dt>
                    <dd>{device?.calibration?.offset ?? "—"}</dd>
                  </div>
                  <div>
                    <dt>Saved in browser</dt>
                    <dd>{device?.calibration?.saved ? "Yes" : "No"}</dd>
                  </div>
                  <div>
                    <dt>Sample age</dt>
                    <dd>
                      {sample.hxAgeMs === 0xffffffff
                        ? "No sample yet"
                        : `${sample.hxAgeMs ?? "—"} ms`}
                    </dd>
                  </div>
                </dl>
                <p className="status">{busy ? "Capturing samples…" : status}</p>
              </section>
              <section className="panel power-calibration">
                <div className="section-heading">
                  <h2>Voltage & current</h2>
                  <span>
                    {device
                      ? "Live FC readings"
                      : "Connect a flight controller"}
                  </span>
                </div>
                <div className="meter-live-grid">
                  <div>
                    <span>FC voltage</span>
                    <strong>
                      {fmt(sample.voltage)} <small>V</small>
                    </strong>
                  </div>
                  <div>
                    <span>FC current</span>
                    <strong>
                      {fmt(sample.current)} <small>A</small>
                    </strong>
                  </div>
                </div>
                <div className="meter-calibrations">
                  <div className="meter-calibration">
                    <div className="meter-calibration-heading">
                      <h3>Voltage</h3>
                      <span>vbat_scale</span>
                    </div>
                    {!device ? (
                      <p className="subtle">
                        Connect the FC to read its voltage scale.
                      </p>
                    ) : identity?.voltageSource !== 1 ? (
                      <p className="subtle">
                        Voltage meter is not configured as ADC.
                      </p>
                    ) : !voltageMeter ? (
                      <p className="subtle">
                        Voltage scale is unavailable from this FC.
                      </p>
                    ) : (
                      <>
                        <label className="meter-field">
                          Measured voltage
                          <span className="input-with-unit">
                            <input
                              aria-label="Measured voltage"
                              type="number"
                              inputMode="decimal"
                              min="0.01"
                              step="any"
                              value={measuredVoltage}
                              disabled={running || fcLocked}
                              onChange={(e) =>
                                setMeasuredVoltage(e.target.value)
                              }
                            />
                            <span>V</span>
                          </span>
                        </label>
                        <dl className="calibration-info meter-scale-info">
                          <div>
                            <dt>Current scale</dt>
                            <dd>{voltageMeter.scale}</dd>
                          </div>
                          <div>
                            <dt>New scale</dt>
                            <dd>{nextVoltageScale ?? "—"}</dd>
                          </div>
                        </dl>
                        {voltageScaleError && (
                          <p role="alert">{voltageScaleError}</p>
                        )}
                        <button
                          className={
                            nextVoltageScale === undefined ? "" : "primary"
                          }
                          disabled={
                            nextVoltageScale === undefined ||
                            running ||
                            busy ||
                            cliOpen
                          }
                          onClick={() => void applyVoltageScale()}
                        >
                          Apply voltage scale
                        </button>
                      </>
                    )}
                  </div>
                  <div className="meter-calibration">
                    <div className="meter-calibration-heading">
                      <h3>Current</h3>
                      <span>
                        {currentMeter
                          ? currentMeter.source === "adc"
                            ? "ibata_scale"
                            : "ibatv_scale"
                          : "scale"}
                      </span>
                    </div>
                    {!device ? (
                      <p className="subtle">
                        Connect the FC to read its current scale.
                      </p>
                    ) : identity?.currentSource === 3 ? (
                      <p className="subtle">
                        ESC current is calibrated by the ESC.
                      </p>
                    ) : identity?.currentSource === 4 ? (
                      <p className="subtle">
                        MSP current source has no FC scale.
                      </p>
                    ) : !currentMeter ? (
                      <p className="subtle">
                        {identity?.currentSource
                          ? "Current scale is unavailable from this FC."
                          : "No current meter is configured."}
                      </p>
                    ) : (
                      <>
                        <label className="meter-field">
                          Measured current
                          <span className="input-with-unit">
                            <input
                              aria-label="Measured current"
                              type="number"
                              inputMode="decimal"
                              min="0.01"
                              step="any"
                              value={measuredCurrent}
                              disabled={running || fcLocked}
                              onChange={(e) =>
                                setMeasuredCurrent(e.target.value)
                              }
                            />
                            <span>A</span>
                          </span>
                        </label>
                        <dl className="calibration-info meter-scale-info">
                          <div>
                            <dt>Current scale</dt>
                            <dd>{currentMeter.scale}</dd>
                          </div>
                          <div>
                            <dt>
                              Offset (
                              {currentMeter.source === "adc" ? "mA" : "cA"})
                            </dt>
                            <dd>{currentMeter.offset}</dd>
                          </div>
                          <div>
                            <dt>New scale</dt>
                            <dd>{nextCurrentScale ?? "—"}</dd>
                          </div>
                        </dl>
                        {currentScaleError && (
                          <p role="alert">{currentScaleError}</p>
                        )}
                        <button
                          className={
                            nextCurrentScale === undefined ? "" : "primary"
                          }
                          disabled={
                            nextCurrentScale === undefined ||
                            running ||
                            busy ||
                            cliOpen
                          }
                          onClick={() => void applyCurrentScale()}
                        >
                          Apply current scale
                        </button>
                      </>
                    )}
                  </div>
                </div>
                <div className="calibration-motor-spin">
                  <div className="section-heading">
                    <h3>Motor spin</h3>
                    <span>
                      {!device
                        ? "Connect a flight controller"
                        : enabled
                          ? "Sliders drive the motors directly"
                          : "Enable outputs to draw current"}
                    </span>
                  </div>
                  {device ? (
                    <>
                      <label className="enable-check">
                        <input
                          type="checkbox"
                          checked={enabled}
                          disabled={!device || running || fcLocked}
                          onChange={(e) => {
                            setEnabled(e.target.checked);
                            if (!e.target.checked)
                              void releaseManual().catch((e) =>
                                setError(String(e)),
                              );
                          }}
                        />
                        <span>Bench is secured and ready.</span>
                      </label>
                      <div className="motor-sliders">
                        {manual.map((value, i) => (
                          <div className="calibration-motor-row" key={i}>
                            <MotorThrottleSlider
                              motor={i}
                              value={value}
                              disabled={
                                !enabled ||
                                running ||
                                fcLocked ||
                                reversingMotor !== undefined
                              }
                              onChange={(next) => void setManualMotor(i, next)}
                            />
                            <button
                              type="button"
                              className="motor-direction"
                              aria-label={`Reverse motor ${i + 1} direction`}
                              aria-pressed={motorReversed[i] ?? false}
                              title={
                                motorReversed[i]
                                  ? `Restore M${i + 1} normal spin direction`
                                  : `Reverse M${i + 1} spin direction`
                              }
                              disabled={
                                !enabled ||
                                running ||
                                fcLocked ||
                                reversingMotor !== undefined
                              }
                              onClick={() => reverseMotorDirection(i)}
                            >
                              <RotateCcw size={13} />
                              <span>{motorReversed[i] ? "REV" : "FWD"}</span>
                            </button>
                          </div>
                        ))}
                      </div>
                      <div className="actions calibration-stop">
                        <button
                          className="stop-button"
                          disabled={running}
                          onClick={() => void stop()}
                        >
                          <CircleStop size={16} /> STOP ALL MOTORS
                        </button>
                      </div>
                    </>
                  ) : (
                    <p className="subtle">
                      Connect a flight controller to spin motors and load the
                      current sensor.
                    </p>
                  )}
                  {meterStatus && <p className="status">{meterStatus}</p>}
                </div>
              </section>
              <FcFeatures
                key={identity?.name ?? "disconnected"}
                focusSerial={focusSerial}
                applySettings={canConfigure ? applyFcSettings : undefined}
                backupDiff={canConfigure ? backupFcDiff : undefined}
                rebootFc={canConfigure && device?.reboot ? rebootFc : undefined}
                locked={running || fcLocked || enabled}
              />
              <Suspense
                fallback={<section className="panel">Loading targets…</section>}
              >
                <ResourceSetup
                  writeCli={canConfigure ? writeResourceCli : undefined}
                  detect={canConfigure ? readFcResources : undefined}
                />
              </Suspense>
            </div>
          )}
          {tab === "cli" && (
            <section className="panel cli-panel">
              <div className="section-heading">
                <h2>Command console</h2>
                <span className="pill">
                  {!device
                    ? "Disconnected"
                    : cliOpen
                      ? "CLI OPEN"
                      : identity?.simulated
                        ? "Simulator"
                        : "Connected"}
                </span>
                <div className="actions">
                  <button
                    className={cliOpen ? "" : "primary"}
                    disabled={
                      cliOpen ? busy : !device?.transport || running || busy
                    }
                    onClick={() => (cliOpen ? void closeCli() : void openCli())}
                  >
                    {cliOpen ? <Power size={14} /> : <Terminal size={14} />}
                    {cliOpen ? "Close CLI" : "Open CLI"}
                  </button>
                  <button
                    disabled={!device?.reboot || running || busy || cliOpen}
                    onClick={() => void rebootFc()}
                  >
                    <RefreshCw size={14} /> Reboot FC
                  </button>
                  <button
                    disabled={!cliLog.length || busy}
                    onClick={() => setCliLog([])}
                  >
                    <Trash2 size={14} /> Clear
                  </button>
                </div>
              </div>
              {!device ? (
                <p className="subtle">
                  Connect a flight controller to open its CLI.
                </p>
              ) : (
                <>
                  {!cliOpen && (
                    <p className="subtle">
                      Open a CLI session to run Betaflight commands over MSP,
                      the same way the Configurator's CLI tab does. The FC
                      pauses telemetry and motor control while the session is
                      open, and arming stays disabled until it reboots.
                    </p>
                  )}
                  <div className="cli-quick">
                    {["version", "status", "diff", "dump"].map((command) => (
                      <button
                        key={command}
                        disabled={busy || !cliOpen}
                        onClick={() => void submitCli(command)}
                      >
                        {command}
                      </button>
                    ))}
                  </div>
                  <div
                    className="cli-output"
                    role="log"
                    aria-label="CLI output"
                  >
                    {cliLog.length ? (
                      cliLog.map((line, index) => (
                        <div key={index} className={`cli-${line.kind}`}>
                          {line.text}
                        </div>
                      ))
                    ) : (
                      <div className="cli-out">…</div>
                    )}
                  </div>
                  <form
                    className="cli-input"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void submitCli(cliInput);
                    }}
                  >
                    <input
                      aria-label="CLI command"
                      value={cliInput}
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={124}
                      disabled={busy || !cliOpen}
                      placeholder={
                        cliOpen
                          ? "resource MOTOR 1 NONE"
                          : "Open the CLI session to type commands"
                      }
                      onChange={(event) => setCliInput(event.target.value)}
                      onKeyDown={(event) => {
                        if (
                          event.key !== "ArrowUp" &&
                          event.key !== "ArrowDown"
                        )
                          return;
                        event.preventDefault();
                        if (!cliHistory.length) return;
                        const next =
                          event.key === "ArrowUp"
                            ? Math.min(cliIndex + 1, cliHistory.length - 1)
                            : cliIndex - 1;
                        setCliIndex(next);
                        setCliInput(
                          next < 0
                            ? ""
                            : cliHistory[cliHistory.length - 1 - next],
                        );
                      }}
                    />
                    <button
                      className="primary"
                      type="submit"
                      disabled={busy || !cliOpen || !cliInput.trim()}
                    >
                      <Send size={14} /> Send
                    </button>
                  </form>
                  <p className="subtle">
                    {cliOpen
                      ? "Save persists settings without rebooting; press Reboot FC when you are ready to apply them."
                      : `Firmware CLI over MSP. ${identity?.name ?? "The FC"} is not in CLI mode; telemetry and motor control run normally.`}
                  </p>
                </>
              )}
            </section>
          )}
          <input
            ref={input}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void importFile(file);
            }}
          />
        </div>
      </main>
      {running && (
        <button className="floating-stop" onClick={() => void stop()}>
          <CircleStop size={20} /> STOP ALL MOTORS
        </button>
      )}
    </div>
  );
}
