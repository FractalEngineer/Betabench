<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/brand/betabench-wordmark.svg">
  <img src="public/brand/betabench-wordmark-light.svg" alt="BetaBench" width="360">
</picture>

A browser-based motor and ESC test bench using a Betaflight flight controller.

**[Open Betabench](https://fractalengineer.github.io/Betabench/)** · [Bench wiki and hardware troubleshooting](docs/WIKI.md) · [Implementation checklist](PLAN.md) · [Firmware and wiring](firmware/README.md) · [Firmware pull request #15868](https://github.com/betaflight/betaflight/pull/15868) · [MSP extension](firmware/PROTOCOL.md)

![BetaBench running the MiniQuadTestBench profile with simulated current, voltage, power and thrust measurements](docs/images/mqtb-profile.png)

_MiniQuadTestBench simulator run; no hardware connected._

## Use

Open the app in desktop Chrome or Edge. Select **Try simulator** to explore without hardware, or **Connect FC** to choose the USB serial port. Close Betaflight Configurator first so the port is available.

Choose MiniQuadTestBench or the 0→100→0 sweep from the profile dropdown. Rename it in that same field, edit the timeline or point table, and select motor outputs. Save a copy to retain custom profiles. Secure the stand, enable the outputs for this run, and press **Run profile**. With an HX711, **Tare load cell before run** is enabled by default and performs the tare before the three-second countdown; uncheck it to keep the current tare offset. Tare and countdown time are outside the recorded run timeline. Stop is always available while connected.

The measurements graph plots live telemetry as soon as a device is connected. Starting a run clears it and plots the recorded sequence; when the run ends the trace holds until you press **Run** on the graph. **Stop** freezes the trace without touching the motors, like an oscilloscope. Hover the graph for a color-keyed crosshair readout, click to pin the readout, and move the free pointer to magnetize a compact value bubble to the nearest plotted sample. Both the live graph and the history comparison graph support horizontal wheel zoom with **Reset view** and a **Smooth** slider. At 0 the chart joins readings with straight lines. The default ±1 uses one neighboring sample on each side to shape the curve. At ±2 through ±10 a centered Gaussian average smooths the displayed values and readouts at the original timestamps. Wider windows can soften short peaks. The axes, recordings and exports stay based on raw readings. The snapped bubble shows time, Δt and percent change from the same trace at the pinned time. Throttle remains stepped, and the chart holds the last sensor reading across a command step until the next update. Throttle uses the recorded command dispatch time when available. **Log rate** in Run setup selects 5–50 Hz in 5 Hz steps and shows the rate and sample interval as `Log rate: 50Hz / 20 ms`, with the expected sample count for the current profile aligned to the right. 25 Hz is the default and the selected rate is saved with the run. **Manual motor test** drives each motor with its own slider while outputs are enabled; a slider holds its value until you change it or press **STOP ALL MOTORS**, and after focusing a slider the mouse wheel nudges it by one percent. When one or more motors are selected, mechanical RPM is displayed in kRPM and ESC temperature from their telemetry is shown as measurements and chart options in the order **Throttle**, **Voltage**, **Current**, **Power**, **Thrust**, **Efficiency**, **RPM (kRPM)**, **ESC temp**. A single selected motor uses unnumbered labels; multiple selected motors use the motor number, such as **RPM 1**, **ESC temp 1**, **RPM 2** and **ESC temp 2**. Stored and exported RPM values remain in RPM.

**CLI** opens a real Betaflight CLI session over the same USB connection, the way Configurator's CLI tab does, so you can read `diff`/`dump`, change settings, and save without leaving the browser. The FC pauses telemetry and motor control while the session is open, and arming stays disabled until it reboots.

![BetaBench running a CLI session over MSP and printing the flight controller's resource map](docs/images/cli.png)

_Simulator CLI session listing the FC resource map; no hardware connected._

The app requires Betaflight MSP API 1.42+ and conventional DShot150/300/600. Reversible/3D and inverted motor outputs are rejected. It reads the configured FC voltage/current sources; accurate electrical measurements require the FC sensors to be connected and calibrated. Shared current and thrust represent the selected motors together, including board consumption. Optional mechanical RPM and ESC temperature depend on configured telemetry support; Betabench asks the ESCs to enable Extended DShot Telemetry while outputs are idle so ESC temperature can be reported during disarmed bench runs. Motor telemetry is polled at up to 50 Hz during recording and its last reading is held between polls, while battery and load-cell readings are requested on every logged sample. Requests that belong to one sample are batched into a single serial write and their replies are matched by MSP command, so the fixed cost of a USB transaction is paid once per sample instead of per source.

A dedicated Web Worker schedules 100 motor commands per second and evaluates the curve independently of the selected log rate. Playback uses standard Betaflight MSP commands and requires no playback firmware patch. Web Serial writes still pass through the page. The app limits outstanding motor commands to two and skips obsolete grid updates when the link or browser falls behind.

At 25 Hz logging with HX711 and ESC telemetry, budget up to 176 MSP requests per second before extra profile points. Betaflight's default 100 Hz serial task has insufficient capacity. On supported boards open **Calibration → FC Features → Set features**, check **Serial task (Hz)**, enter 500, apply settings and reboot. A completed run that misses its logging target shows the rate in orange with a shortcut to that setting. Check link latency and task load if the warning persists.

If current stays at zero on a later step, first check for [loss of battery detection](docs/WIKI.md#battery-detection-check) during the preceding voltage rebound. New runs save cell count, battery state and the reported current. Missing detection leaves gaps in power and current. If an RC filter is fitted, the 1 k series resistor must sit between the INA186 output and the 100 nF/ADC node because the INA186 is only rated for about 1 nF of direct capacitive load.

Betaflight 2026.12.1 and later stop disarmed motor-test outputs when the flight controller loses its USB link. The app shows a USB-disconnect warning on older firmware. A browser failure can leave the USB link active and the motors running, so keep a physical power cutoff available.

Runs marked `profile-synchronous-v1` share a monotonic time origin after preflight and chart warm-up. Every distinct profile point before the endpoint adds a logical command and sample when it falls between regular slots. The endpoint stops outputs immediately even if the final read is pending. Missing a required boundary aborts the run.

- `t` is the scheduled sample slot. `acquiredTimeMs` records completion and `latencyMs` records the difference.
- `commandTimeMs` is the paired profile slot. `commandIssuedMs` records when the page initiated the motor write. Physical application time at the ESC remains unknown.
- `playback` in JSON records the command target, count of completed writes and maximum dispatch delay. History compares delivered and planned commands. `achievedSampleRateHz` uses acquisition times. Check both rates and the longest gap when comparing runs.

Browser playback cannot guarantee real-time delivery or synchronize independent sensor clocks. Hidden pages, command delays over 250 ms, stale telemetry, serial failures and storage failures abort a run. Reconnection never resumes it.

Telemetry transactions can overlap. At 40–50 Hz two sample batches may be outstanding. At 55–85 Hz the limit is three and at 90–100 Hz it is four. Sensor refresh rates remain independent. Each sample records `batteryTimeMs`, `motorTelemetryTimeMs`, and `hxTimeMs` during acquisition. Battery and motor telemetry use reply receipt times. The HX711 driver timestamps conversions in microseconds. The recorder maps those ticks to the browser clock as samples arrive, using request timing and the reported age. No saved-run retiming is applied. CSV exports also include `acquired_time_ms` and those per-source times with `esc_telemetry_invalid_pct` and `esc_telemetry_rejected`. New FC replies include raw `reportedRpm` (`reported_rpm` in CSV), left blank between polls. ESC RPM and temperature use Betaflight's rolling invalid-packet percentage plus per-motor plausibility checks: an isolated single-sample spike is held at its last accepted value and flagged, while repeated new values and commanded throttle rises are accepted. A degraded link (50% or more invalid packets) or held value is indicated in the telemetry header. These measures cannot change sensor physics: the HX711 runs at its hardware-selected 10 or 80 SPS rate (about 90 ms per conversion at 10 SPS), and thrust can lag RPM during motor acceleration even after timestamp alignment. Tying the HX711 RATE pin high selects 80 SPS when the board supports it.

## Profiles and results

- Drag individual points in time and throttle or edit them numerically. Nearby horizontal/vertical alignments snap into place; hold Alt to bypass snapping. Double-click to add points. Holds, linear ramps, explicit Stop, and minimum running throttle are distinct. A normal 0% endpoint means stopped; **MIN RUN** changes zero to DShot's minimum running command.
- MiniQuadTestBench is a normalized 28-second sequence; the triangular sweep defaults to six seconds each way.
- Profiles and runs are saved in IndexedDB in this browser and origin. Clearing browser/site data removes them. Browser history is not a backup: export runs you want to keep.
- CSV contains timestamped measurements with units, requested throttle/outputs, transmitted outputs, available FC output readback, and optional load-cell/RPM/ESC-temperature data. JSON contains the complete run and its profile, equipment notes, firmware identity, and calibration snapshot. JSON runs and profiles can be imported.
- Throttle, voltage, current, power, thrust, efficiency, RPM and ESC temperature curves can be displayed together in distinct colors. History reserves a comparison area at the top of the page and lists saved runs below it. Overlays follow pick order: the first selected run is solid, the second dashed and the third dotted, with matching boxes and labels on the saved runs. Hovering the comparison graph shows each run's notes and the percentage difference from the first selected run; click to pin it, use the snapped free-pointer bubble, adjust **Smooth**, or zoom horizontally with the mouse wheel and **Reset view**. Saved runs summarize +/-100 ms around the midpoint of the last full-throttle hold in the profile, averaging thrust, current and power before calculating efficiency; profiles without a usable full-throttle hold fall back to the peak-thrust sample. Load-cell units can be g, kg, N or lbf; exported measurements remain in grams. Missing measurements stay empty; efficiency pairs thrust with the latest power reading available at the load-cell timestamp and fades smoothly to zero below 2 W to suppress low-power division spikes without a hard cutoff. Simulated runs are explicitly marked.

## Calibration

![BetaBench Calibration page showing load-cell controls, live voltage and current calibration, target and pad selection, and generated resource CLI](docs/images/load-cell.png)

_Simulator Calibration setup with a manually selected target; no hardware connected._

The **Load cell** section calibrates the HX711 scale. Build the optional firmware with `ENABLE_HX711=1`, connect an HX711 to free GPIO resources, then tare the empty stand and enter a known mass in grams. **Tare** and **Calibrate** persist and verify the result in this browser immediately for this FC UID; there is no separate calibration-save step. Capture needs stopped motors and stable samples. GPIO assignments alone are stored on the FC. Calibration and logs can be exported with run JSON.

The **Voltage & current** section displays live FC readings. Enter the reading from an external meter to calculate the corrected scale, then apply it to the FC and save it through `MSP_EEPROM_WRITE`. Voltage scale uses `vbat_scale`; ADC current scale uses `ibata_scale`, with the stored current offset included in the calculation. Motor spin sliders in this section load the current sensor while outputs are enabled. Each motor also has a **FWD/REV** direction button; changing direction stops all outputs first, sends the blocking DShot spin-direction command, and saves the setting in the ESC.

Press **Detect** to read the FC's current assignments, including any HX711 pins it already has, then reuse or change them. Otherwise search for and explicitly select a target and choose repurposed pads; no target is preselected. The helper uses the selected target configuration to release every mapped resource on the two GPIOs, then assigns HX711 clock/data and saves. Motor, servo, LED, beeper, PINIO, ADC and bus resources are supported; **Custom GPIO…** accepts a GPIO directly. No port-assignment paste is required and no serial/protocol settings are changed. Custom supports resource dumps from remapped FCs. CLRACINGF4 can use TX4/PA0 for clock and RX4/PA1 for data, with USB for MSP. Copy the commands into Configurator, or press **Write to FC** to run them in a CLI session and save; use **Reboot FC** in **FC Features** to activate the new pins. Pins are assigned through normal Betaflight CLI resources without changing the board target. See the [firmware guide](firmware/README.md) for signal voltage, complete commands, restoration, and build instructions.

**FC Features** includes **Backup diff all** and two separate command previews. **Free resources** disables selected consumers such as GPS, OSD and unused sensors. **Set features** can write the serial task rate (100–2000 Hz) and the active battery profile's cell count (1–24, or 0 for automatic). Only checked settings in the group you apply are written. Reboot to apply and restore your configuration before flight. A forced count still depends on [battery presence detection](docs/WIKI.md#battery-detection-check).

**Dev mode** in Run setup or next to the Calibration heading extends the Test bench log rate slider to 100 Hz in 5 Hz steps. Switching it off or reloading restores the normal rate. Above 50 Hz current readings may repeat. The 100 Hz motor command rate stays the same.

## Development

Node.js 22 or newer:

```sh
npm ci
npm run dev
npm test
npm run build
npx playwright test
```

The dev URL is `http://127.0.0.1:5173/Betabench/`. Browser tests use installed Microsoft Edge. Set `BETABENCH_BASE_URL` to test another deployment. For a Chromium-only environment, change the Playwright `channel` or install Edge with `npx playwright install msedge`.

The resource helper ships a generated snapshot of [Betaflight target configurations](https://github.com/betaflight/config), pinned to the revision in `src/targets.json`. Each target records its source header. To refresh it from a config checkout:

```sh
python scripts/update-targets.py /path/to/betaflight/config
npx prettier --write src/targets.json
python scripts/test_update_targets.py
```

The deployment workflow runs unit tests and the production build on pull requests, and deploys `main` through GitHub Pages. Source and the lockfile are tracked; `dist/`, dependencies, build tools, and the isolated firmware worktree are ignored.

## Validation

The web app and the `USE_HX711` firmware build have been exercised together on physical hardware, including load-cell calibration. Browser flows stay covered by the unit and Edge test suites.

## Attribution and licensing

Web application: MIT, see [LICENSE](LICENSE). Firmware changes: GPL-3.0-or-later, retained within Betaflight and the exported patch.

The MQTB preset follows [Jye Smith's dshot-esc-tester](https://github.com/JyeSmith/dshot-esc-tester/blob/8695f27fb705892a0906acddc60b4a4e8dfb21a3/dshot-esc-tester.ino), with boot-relative timing normalized and the implicit near-full hold made explicit. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

### 3D VBat charts

Record the same profile at different starting voltages with the same motors selected. In **Run history**, select at least three completed runs at different starting voltages. Use **Select all** below the comparison plot to include every run. Click **Make 3D VBat chart** to open the new snapshot in **3D charts**. The first positive VBat sample sets each row's position, so start with a settled supply. Click a chart title to rename it. Press Enter or click away to save, or Escape to cancel. Use **JSON** to transfer a chart to CrowdBench. Check several saved charts to compare them on the same axes. Removing original runs leaves snapshots intact. Snapshots use additional browser storage on the same origin. Keep JSON exports for backup.

The axes show profile time in seconds, starting voltage in volts and the selected measurement. Select one measurement for a heatmap in its own units. Select several for translucent nets in the 2D chart colors. When comparing charts, a single measurement uses its original units and each chart gets a color. With multiple measurements, each metric shares one peak across all selected charts and each chart gets a line pattern. Hover for the original units. Choose a motor for RPM and ESC temperature. Each row follows its recorded samples. Between adjacent samples, the viewer interpolates linearly onto the shared time grid. Missing readings leave holes. Open the run list under the chart for battery detection losses. Drag to rotate, scroll to zoom, or use Orbit, Front, Side and Top. Rendering requires WebGL.

#### Current dropouts on a regulated 1S bench supply

In the Betaflight firmware used here, disarmed battery detection accepts stable voltage from `vbat_detect_cell_voltage` through `vbat_max_cell_voltage` inclusive, or strictly above twice the detection threshold. Defaults are 300 and 430 in hundredths of a volt. The exclusion zone helps reject USB power. Losing detection clears cell count and resets the current meter. Forcing a cell count only takes effect after detection. Changing the low-voltage warning or critical threshold does not change detection.

In **Calibration → FC Features → Set features**, hover over each setting for details. The VBat fields use centivolts and only checked settings are applied. For a dedicated regulated supply spanning 2.28–4.34 V, record both original values with `get vbat_detect_cell_voltage` and `get vbat_max_cell_voltage`. A bench-only example is `set vbat_detect_cell_voltage = 220` and `set vbat_max_cell_voltage = 435`, followed by `save`. Check the supply with an independent meter and investigate overshoot first. Verify battery state and cell count under load and on USB alone. Lowering detection to 220 makes anything over 4.40 V eligible as a battery, including USB leakage on some boards. Restore the original settings afterward. These values are not safe discharge or charge limits for a real cell.
