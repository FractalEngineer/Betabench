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

const featureOptions = [
  {
    key: "force_battery_cell_count",
    label: "Force battery cell count",
    input: "Cell count",
    min: 0,
    max: 24,
    initial: "1",
    tip: "Use 1–24 cells for the active battery profile or 0 for automatic detection. This does not override battery detection.",
  },
  {
    key: "vbat_detect_cell_voltage",
    label: "VBat detection (cV)",
    input: "VBat detection in centivolts",
    min: 0,
    max: 2000,
    initial: "220",
    tip: "vbat_detect_cell_voltage · 220 = 2.20 V. Lower threshold for a regulated 1S bench supply. Above twice this value, USB power may be detected as a battery. Restore before flight.",
  },
  {
    key: "vbat_max_cell_voltage",
    label: "VBat maximum (cV)",
    input: "VBat maximum in centivolts",
    min: 100,
    max: 500,
    initial: "435",
    tip: "vbat_max_cell_voltage · 435 = 4.35 V. Upper 1S detection threshold for supply rebound. Affects automatic cell count. Keep above the profile minimum and at least as high as full and warning voltages. Restore before flight.",
  },
  {
    key: "serial_update_rate_hz",
    label: "Serial task (Hz)",
    input: "Serial task rate in Hz",
    min: 100,
    max: 2000,
    initial: "500",
    tip: "Use 100–2000 Hz. Start at 500 Hz for bench logging.",
  },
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
  const [enabled, setEnabled] = useState<string[]>([]);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(featureOptions.map((o) => [o.key, o.initial])),
  );
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const checked = featureOptions.filter((o) => enabled.includes(o.key));
  const invalid = checked.filter(
    (o) => !validInteger(values[o.key], o.min, o.max),
  );
  const reversed =
    enabled.includes("vbat_detect_cell_voltage") &&
    enabled.includes("vbat_max_cell_voltage") &&
    Number(values.vbat_detect_cell_voltage) >=
      Number(values.vbat_max_cell_voltage);
  const settings =
    invalid.length || reversed
      ? []
      : checked.map((o) => "set " + o.key + " = " + Number(values[o.key]));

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
      else setEnabled([]);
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
          <h3 title="Disable unused features for the bench. Back up the FC first.">
            Free resources
          </h3>
          <div className="cleanup-options">
            {cleanupOptions.map(([label, command]) => (
              <label
                key={command}
                title={
                  "Disable " + label + " on the bench. CLI command — " + command
                }
              >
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
          <h3 title="Only checked settings are written. Prefilled values are suggestions, not readings from the FC.">
            Set features
          </h3>
          {featureOptions.map((o) => {
            const selected = enabled.includes(o.key);
            const bad = invalid.includes(o);
            return (
              <div key={o.key} title={o.tip} className="feature-setting">
                <label>
                  <input
                    type="checkbox"
                    autoFocus={focusSerial && o.key === "serial_update_rate_hz"}
                    checked={selected}
                    disabled={busy}
                    onChange={(e) =>
                      setEnabled(
                        e.target.checked
                          ? [...enabled, o.key]
                          : enabled.filter((key) => key !== o.key),
                      )
                    }
                  />
                  {o.label}
                </label>
                <input
                  type="number"
                  min={o.min}
                  max={o.max}
                  step={1}
                  aria-label={o.input}
                  disabled={!selected || busy}
                  value={values[o.key]}
                  aria-invalid={bad || (reversed && o.key.startsWith("vbat_"))}
                  onChange={(e) =>
                    setValues({ ...values, [o.key]: e.target.value })
                  }
                />
              </div>
            );
          })}
          {invalid.map((o) => (
            <span role="alert" key={o.key}>
              {o.label} requires a whole number from {o.min} to {o.max}.
            </span>
          ))}
          {reversed && (
            <span role="alert">VBat detection must be below the maximum.</span>
          )}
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
