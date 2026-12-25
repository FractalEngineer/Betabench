import { useState } from "react";
import { Download, Power, RefreshCw, Save } from "lucide-react";

const cleanupOptions = [
  ["GPS", "feature -GPS"],
  ["Telemetry", "feature -TELEMETRY"],
  ["OSD", "feature -OSD"],
  ["LED strip", "feature -LED_STRIP"],
  ["Display", "feature -DISPLAY"],
  ["ESC sensor", "feature -ESC_SENSOR"],
  ["Accelerometer", "set acc_hardware = NONE"],
  ["Barometer", "set baro_hardware = NONE"],
  ["Magnetometer", "set mag_hardware = NONE"],
];

type Props = {
  focusSerial: boolean;
  locked: boolean;
  applySettings?: (lines: string[]) => Promise<void>;
  backupDiff?: () => Promise<void>;
  rebootFc?: () => Promise<void>;
};

function validInteger(text: string, min: number, max: number) {
  const value = Number(text);
  return (
    text.trim() !== "" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

export function FcFeatures({
  focusSerial,
  locked,
  applySettings,
  backupDiff,
  rebootFc,
}: Props) {
  const [cleanup, setCleanup] = useState<string[]>([]);
  const [useCells, setUseCells] = useState(false);
  const [cells, setCells] = useState("1");
  const [useSerial, setUseSerial] = useState(false);
  const [serial, setSerial] = useState("500");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const invalidCells = useCells && !validInteger(cells, 0, 24);
  const invalidSerial = useSerial && !validInteger(serial, 100, 2000);
  const settings: string[] = [];
  if (!invalidCells && !invalidSerial) {
    if (useCells)
      settings.push("set force_battery_cell_count = " + Number(cells));
    if (useSerial)
      settings.push("set serial_update_rate_hz = " + Number(serial));
  }

  async function perform(action: () => Promise<void>, success: string) {
    if (busy || locked) return;
    setBusy(true);
    setStatus("");
    try {
      await action();
      setStatus(success);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function apply(group: "cleanup" | "settings") {
    const commands = group === "cleanup" ? cleanup : settings;
    if (!applySettings || !commands.length) return;
    void perform(async () => {
      await applySettings(commands);
      if (group === "cleanup") setCleanup([]);
      else {
        setUseCells(false);
        setUseSerial(false);
      }
    }, "Bench changes saved. Reboot the FC to apply.");
  }

  return (
    <section className="panel fc-features" aria-label="FC Features">
      <div className="section-heading">
        <h2>FC Features</h2>
        <div className="actions">
          <button
            type="button"
            disabled={!backupDiff || busy}
            onClick={() =>
              backupDiff &&
              void perform(backupDiff, "Configuration backup downloaded.")
            }
          >
            <Download size={14} /> Backup diff all
          </button>
          <button
            type="button"
            disabled={!rebootFc || busy}
            onClick={() => rebootFc && void perform(rebootFc, "")}
          >
            <RefreshCw size={14} /> Reboot FC
          </button>
        </div>
      </div>
      <div className="feature-groups">
        <div>
          <h3>Free resources</h3>
          <p className="subtle">
            Disable unused features for the bench. Back up the FC first.
          </p>
          <div className="cleanup-options">
            {cleanupOptions.map(([label, command]) => (
              <label key={command}>
                <input
                  type="checkbox"
                  checked={cleanup.includes(command)}
                  disabled={busy}
                  onChange={(event) =>
                    setCleanup(
                      event.target.checked
                        ? [...cleanup, command]
                        : cleanup.filter((line) => line !== command),
                    )
                  }
                />
                {label}
              </label>
            ))}
          </div>
          {cleanup.length > 0 && (
            <pre className="cleanup-command">
              {[...cleanup, "save noreboot"].join("\n")}
            </pre>
          )}
          <button
            type="button"
            disabled={!applySettings || !cleanup.length || busy}
            onClick={() => apply("cleanup")}
          >
            <Power size={14} /> Apply selected
          </button>
        </div>
        <div>
          <h3>Set features</h3>
          <p className="subtle">
            Check the settings to write. Values shown are suggestions until
            applied.
          </p>
          <div className="feature-setting">
            <label>
              <input
                type="checkbox"
                checked={useCells}
                disabled={busy}
                onChange={(event) => setUseCells(event.target.checked)}
              />
              Force battery cell count
            </label>
            <input
              type="number"
              min={0}
              max={24}
              step={1}
              aria-label="Cell count"
              disabled={!useCells || busy}
              value={cells}
              aria-invalid={invalidCells}
              onChange={(event) => setCells(event.target.value)}
            />
          </div>
          <p className="subtle" role={invalidCells ? "alert" : undefined}>
            Use 1–24 cells for the active battery profile or 0 for automatic
            detection. Voltage rebound can still interrupt current sensing.
          </p>
          <div className="feature-setting">
            <label>
              <input
                type="checkbox"
                autoFocus={focusSerial}
                checked={useSerial}
                disabled={busy}
                onChange={(event) => setUseSerial(event.target.checked)}
              />
              Serial task (Hz)
            </label>
            <input
              type="number"
              min={100}
              max={2000}
              step={1}
              aria-label="Serial task rate in Hz"
              disabled={!useSerial || busy}
              value={serial}
              aria-invalid={invalidSerial}
              onChange={(event) => setSerial(event.target.value)}
            />
          </div>
          <p className="subtle" role={invalidSerial ? "alert" : undefined}>
            Use 100–2000 Hz. Start at 500 Hz for bench logging.
          </p>
          {settings.length > 0 && (
            <pre className="settings-command">
              {[...settings, "save noreboot"].join("\n")}
            </pre>
          )}
          <button
            type="button"
            className="primary"
            disabled={!applySettings || !settings.length || busy}
            onClick={() => apply("settings")}
          >
            <Save size={14} /> Apply settings
          </button>
        </div>
      </div>
      <p className="subtle" role="status">
        {busy
          ? "Working…"
          : locked
            ? "Stop motors, disable outputs and close the CLI before changing FC settings."
            : status ||
              "Each group saves separately. Reboot the FC to apply saved changes."}
      </p>
    </section>
  );
}
