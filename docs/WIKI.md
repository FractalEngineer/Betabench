<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/brand/betabench-wordmark.svg">
  <img src="../public/brand/betabench-wordmark-light.svg" alt="BetaBench" width="300">
</picture>

# BetaBench bench wiki

This is the practical guide for running a motor and ESC on a BetaBench stand and
for diagnosing the measurements when the setup is not behaving. It covers the
whole path from the battery and sensors to the chart, including the hardware
lessons learned while bringing the bench up to 50 Hz with a usable current and
thrust trace.

The firmware protocol, GPIO commands and build steps live in the
[firmware guide](../firmware/README.md) and [MSP extension
document](../firmware/PROTOCOL.md). The application-level summary is in the
[README](../README.md).

> **Bench safety:** Use a restrained stand and remove propellers while setting
> up, changing wiring, or calibrating. Keep a physical power cutoff within
> reach. A browser crash, USB fault, or software hang can leave the last motor
> command active on older firmware. Betaflight 2026.12.1 and later stop
> disarmed motor-test outputs when the USB link drops, but the physical cutoff
> is still the reliable stop.

## Contents

- [System at a glance](#system-at-a-glance)
- [Before the first run](#before-the-first-run)
- [Calibration](#calibration)
- [Planning and running a profile](#planning-and-running-a-profile)
- [How the log is produced](#how-the-log-is-produced)
- [Reading the charts and exports](#reading-the-charts-and-exports)
- [What this bench investigation established](#what-this-bench-investigation-established)
- [Hardware troubleshooting guide](#hardware-troubleshooting-guide)
- [Repeatable bring-up checklist](#repeatable-bring-up-checklist)

## System at a glance

BetaBench is a browser-based test bench. The browser talks to a Betaflight
flight controller over USB Web Serial using MSP. The flight controller runs
conventional DShot motor outputs, reads the battery voltage and current
sensors, and optionally returns raw readings from an HX711 load-cell amplifier
using Betaflight's HX711 extension. The browser owns the profile, the run
clock, logging, calibration, and charts.

```text
throttle profile
      |
      v
logical playback clock
      |
      +--> MSP_SET_MOTOR ---------> FC DShot outputs --> motors / ESCs
      |
      +--> MSP_BATTERY_STATE -----> battery voltage and current
      |
      +--> MSP_MOTOR_TELEMETRY ---> RPM and ESC temperature (when supported)
      |
      +--> MSP2_SENSOR_HX711 -----> raw HX711 counts --> thrust in grams
```

The important consequences are:

- The FC supplies the motor outputs and reads the board's voltage and current
  sensors. BetaBench does not add a second current meter.
- Shared current and thrust represent the selected motors together, including
  board consumption.
- RPM and ESC temperature are optional and depend on the ESC and Betaflight
  telemetry configuration.
- Mechanical thrust is optional and requires the `ENABLE_HX711=1` firmware
  build, an HX711 wired to free GPIOs, and a calibrated load cell.
- Voltage, current, HX711, and ESC telemetry are different physical sensors with
  different acquisition times. Their raw timestamps are part of the log.

## Before the first run

### Flight controller and firmware

Use desktop Chrome or Edge. The application requires Betaflight MSP API 1.42 or
later and conventional DShot150, DShot300, or DShot600 outputs. Reversible/3D
and inverted motor outputs are rejected so that a profile cannot silently spin
a motor in the wrong direction.

Stock Betaflight handles motor output and the battery measurements. The
HX711 load-cell reading requires the optional
[HX711 build](../firmware/README.md). Betaflight 2026.12.1 or later is strongly
recommended because it stops disarmed motor-test outputs when USB disconnects.
Older firmware can keep the last output active after a lost browser or USB
link.

### Wiring rules

**HX711 and load cell**

- Use the HX711's channel A, gain 128 input and the load cell's normal
  excitation and signal wiring.
- Use 3.3 V-compatible logic. Do not feed a 5 V DOUT signal into an FC GPIO.
- Connect a common ground between the HX711 and FC.
- Assign two free GPIOs to `HX711_SCK` and `HX711_DOUT`. The pins must not be
  missing, identical, or still owned by another peripheral.
- The module's RATE hardware connection selects 10 samples/s or 80 samples/s.
  A 10 SPS conversion takes about 90 ms. Not every HX711 board supports
  80 SPS.
- The interface does not require the load-cell signal to have one particular
  polarity; calibration accepts either sign. Physical mounting, preload, and
  load-path alignment still matter.
- Use a rigid, guided load path through the cell. Route wiring so the cell does
  not carry cable tension or connector weight.

**Voltage and current sensing**

- Confirm Betaflight is configured to use the board's actual voltage source and
  current source. A virtual or ESC current source will not behave like the
  board's INA186/ADC meter.
- The current-sense amplifier output drives a high-impedance ADC input. Keep
  that trace short and keep high-current motor returns away from it.
- Do not add a large capacitor directly from a current-sense amplifier output
  to ground. The INA186 is rated for only about 1 nF of direct capacitive load.
- If an RC filter is used, put the series resistor between the amplifier output
  and the ADC node, with the capacitor on the ADC side:

```text
INA186 output ---[ 1 k ]---+--- FC current ADC input
                           |
                         [100 nF]
                           |
                          GND
```

The 1 k resistor isolates the amplifier from the capacitor, so the 100 nF is
not a direct capacitive load on the INA186 output. The RC corner is about
1.6 kHz. A 100 pF capacitor with 1 k gives about 1.6 MHz and is a much smaller
load, but the 1 k / 100 nF arrangement is the one that was bench-tested here
and gave a clear improvement on the tested AIO.

The preceding filter values are a starting point for a clean current signal,
not a substitute for checking the actual board schematic, component
population, and amplifier supply. A board can differ from its public
schematic.

**Motor outputs and ESC telemetry**

- Use the intended motor outputs and confirm the output resources have not
  been remapped by another bench change.
- ESC RPM and temperature require compatible Extended DShot Telemetry support.
  BetaBench asks ESCs to enable telemetry while outputs are idle.
- A single ground reference and short signal wiring matter more as DShot rate
  rises. Long, unshielded bench leads can make telemetry intermittently
  invalid.

### Freeing FC resources and setting the serial task

Under **Calibration → FC Features**, stop motors, disable outputs, close any
open CLI session and use **Backup diff all**. The numbers shown are proposed
values. Check only the changes you want, then inspect the command preview.
Each group saves separately with `save noreboot`. Use **Reboot FC** to apply.

In **Free resources**, disable
unused GPS, telemetry, OSD, LED strip, display, ESC sensor, accelerometer,
barometer, or magnetometer consumers only if they are not needed during the
bench session. Use **Apply selected** to save those changes. Restore the
backup before returning the FC to an aircraft.

In **Set features**, check **Force battery cell count** to set
`force_battery_cell_count` on the active battery profile. Enter the actual
pack count from 1 to 24 or enter 0 to restore automatic counting. Click
**Apply settings** and reboot. Unchecking the box leaves the FC unchanged.
See [Battery detection check](#battery-detection-check) for why current
sensing can still drop out with a fixed count.

HX711 pin assignment is separate from feature cleanup. **Calibration → HX711
resources** releases the selected pins and writes `HX711_SCK` and
`HX711_DOUT`. It does not change other serial ports. The FC must reboot before
the new assignments are active. If the FC has custom remaps, use a matching
custom resource dump rather than trusting target defaults.

Betaflight's default serial task runs at 100 Hz. Motor commands alone target
100 Hz. Add one battery request and an optional HX711 request per sample,
up to 50 ESC telemetry requests per second and one arming check per second.
With all sources enabled that gives up to 176 requests/s at 25 Hz logging
and 251 at 50 Hz, before extra profile points. Experimental 100 Hz logging
can need 351 requests/s. In **FC Features → Set features**, check
**Serial task (Hz)**, enter 500 and select **Apply settings**. The equivalent
CLI commands with an immediate reboot are

```text
set serial_update_rate_hz = 500
save
```

After using **Apply settings**, reboot the FC. At 50 Hz logging, 500 Hz is the bench-tested setting.
Betaflight permits values from 100 to 2000 Hz, but a higher number is not a
promise that the F405, USB link, or browser can sustain the full workload.
This setting is the FC's serial service-task rate, not a UART baud rate.
The app defaults to 25 Hz and remembers a valid selection from 5–50 Hz in
5 Hz steps. A completed run with missing slots or a low displayed logging rate
shows the rate in orange. The adjacent link focuses **Serial task (Hz)**.
Applying and saving the change requires an explicit action.

Turn on **Dev mode** in Run setup or beside the Calibration heading to extend the **Log rate**
slider on Test bench to 100 Hz in 5 Hz steps. Enabling this mode keeps the
current rate until you change it. Disabling it or reloading the page restores
your saved normal rate. Motor commands remain at 100 Hz throughout.
At 100 Hz the logger requests a row every 10 ms. Current refreshes at 50 Hz,
ESC telemetry is polled at up to 50 Hz and the HX711 has its own conversion
clock. Repeated values are expected. Compare HX sequence numbers to count
distinct readings. A higher row rate cannot restore missing conversions.

### Battery voltage and current low-pass filters

Betaflight's `ibat_lpf_period` and `vbat_display_lpf_period` are PT1 cutoff
periods in tenths of a second. Period `10` means a 1.0 s period, or about a
1 Hz cutoff; period `1` means a 0.1 s period, or about a 10 Hz cutoff. The
default current filter is therefore already quite slow.

That filter is useful for smoothing the displayed current, but it does not
make a noisy sensor clean and it cannot explain a single ramp that stays at
zero while a similar earlier ramp responded normally. Lowering both periods to
`1` can be used briefly as a diagnostic to see whether a repeatable lag
collapses to the filter's expected delay. It is not a blanket fix, and the
settings should be chosen deliberately rather than left fast by accident. A
filter cannot repair a capacitive load on the amplifier output, a bad solder
joint, a saturated sensor, or a supply brownout. These filter periods are
measurement settings. **Free resources** leaves both periods unchanged.

## Calibration

Calibration is done with motors stopped and the stand unloaded unless a known
mass is being applied.

### Voltage and current

The **Voltage & current** section shows the FC's live readings. Compare them
with a suitable external meter at a steady, moderate operating point. Enter
the meter reading and apply the generated scale. Betaflight stores the voltage
scale as `vbat_scale`; the ADC current meter uses `ibata_scale` with
`ibata_offset`. The applied values are saved through `MSP_EEPROM_WRITE`.

Calibrate current at a current where the external meter is accurate and well
above the sensor offset. A zero-load current reading is useful for checking
offset, not for setting gain.

Motor spin sliders can load the current sensor or check that each motor turns
freely. The **FWD/REV** button beside each slider changes that ESC's DShot spin
direction and saves it. Betabench stops all outputs first because the blocking
DShot command briefly disables the motor outputs; re-enable or raise the
slider after the direction change completes.

### Load cell

With the stand empty and mechanically settled:

1. Select the intended display unit.
2. Tare the load cell. The capture needs distinct, fresh, stable samples and
   does not replace the previous tare if the stand is moving.
3. Apply a known mass that produces a clear change in raw counts.
4. Enter the known value and calibrate.

The HX711's 80 SPS mode is noisier in raw counts than 10 SPS. The application
allows a wider capture noise floor at high rate, but a moving stand, loose
mount, or electrically noisy wiring can still make capture fail. Use 10 SPS
when its ~90 ms conversion period is acceptable; use 80 SPS when thrust
timing matters more and the mechanical installation is stable enough to
tolerate the extra noise.

Calibration and tare are stored in this browser and origin, keyed by the FC
UID. They are not written to FC flash. Clearing site data removes them, and a
different FC UID starts with a different calibration. Export run JSON or keep
a calibration record if the setup must be reproduced.

## Planning and running a profile

A profile is a time/throttle curve with exact points. Steps, holds, linear
ramps, explicit Stop, and minimum running throttle are distinct. The
MiniQuadTestBench profile is a normalized 28-second sequence. The other preset
is a 0→100→0 sweep with six seconds up and six seconds down. Profiles, runs,
and calibration live in browser storage; export anything that matters.

Choose the profile, select the active motor outputs, give the run useful
equipment and firmware notes, choose a log rate, and enable the outputs for
this run. The default log rate is 25 Hz. The rate slider covers 5–50 Hz and
displays the rate with its sample interval, for example `50Hz / 20 ms`, plus
the expected sample count for the current profile.

The sequence for **Run profile** is:

1. Optional load-cell tare, if enabled. Tare is outside the recorded run
   timeline.
2. A three-second countdown.
3. Device preflight, arming inhibition, an initial idle measurement, and a
   short chart warm-up.
4. A Web Worker schedules 100 Hz motor commands and the selected log rate
   from one monotonic clock. The page sends standard MSP commands over Web
   Serial. Playback requires no firmware modification.
5. Each distinct point before the end has a required logical command and
   sample. Late regular commands are skipped to avoid a burst of old values.
6. Stop takes priority over unfinished reads at the endpoint. A missed
   required boundary aborts the run.

Arming inhibition is requested for the bench run, and the FC must remain
disarmed. A hidden page, delayed command, stale telemetry, serial failure, or
storage failure aborts the run; reconnection never resumes a partial run.

Two controls are easy to confuse:

- **Stop** on the plot freezes the trace. It does not command the motors to
  stop.
- **STOP ALL MOTORS** issues the motor stop command. Use it when a manual
  slider or a live test must be stopped without waiting for the plot. The
  physical power cutoff remains the final backstop.

Manual motor-test sliders hold their values until changed or until **STOP ALL
MOTORS** is pressed. They are behind the same explicit output-enable gate as a
run. Once a slider has focus, the mouse wheel steps its throttle by one percent;
the wheel is ignored until that slider is focused.

## How the log is produced

Each sample has a scheduled logical time `t`. A profile-synchronous run uses
a page-local `performance.now()` origin after preflight and chart warm-up.

The log records separate times for scheduling and acquisition.

- `t` is the scheduled playback slot.
- `commandTimeMs` identifies the profile time paired with the sample.
- `commandIssuedMs` records when the page initiated that motor write.
- `acquiredTimeMs` is when the measurement transaction actually completed.
- `latencyMs` is `acquiredTimeMs - t`.

The page starts its own monotonic timer after the worker signals readiness.
The worker schedules relative to the start message. Both run duration and
sensor timestamps use the page clock. No wall-clock subtraction is used.
The worker normally sleeps between slots. If timers repeatedly wake over
5 ms late, it checks deadlines via queued worker messages until timer
precision recovers. This can increase CPU usage during playback.
Late requests can still use their original slot for up to one period with
pipelined reads and half a period with single reads. Larger overruns skip
regular slots. Required profile boundaries remain mandatory.

Within a sample, battery and HX711 requests are made every sample. ESC motor
telemetry is requested at up to 50 Hz and its last valid reading is held
between polls. Arming status is checked about once per second. The MSP
requests belonging to one sample are batched into one USB write and their
replies are matched by command, so one sample does not pay a separate USB
round trip for every sensor. The app tracks motor replies independently of sensor reads.
At most two motor commands can await acknowledgement. Stop bypasses
this limit and checks FC output readback.

At 40–50 Hz up to two telemetry batches may await replies. At 55–85 Hz
the limit is three and at 90–100 Hz it is four. The FC processes them in order. A later batch detected
before the previous batch completes interrupts capture. Stop goes out at
the deadline. On normal completion, previously requested replies can be
recorded during stop confirmation. An acquisition timestamp just past the
end can therefore represent the final USB delivery.

`sampleRequestedMs` measures when the page submitted the sensor request.
`acquiredTimeMs` measures when it finished. Several replies can arrive
together. The recorder timestamps replies on the same browser clock as
motor commands. As each HX711 sample arrives, the recorder uses its FC
microsecond timestamp to preserve conversion spacing. The request and
reply times minus the reported age constrain the clock offset. The estimate
allows for drift, counter rollover and repeated conversions. USB transport
and age rounding still limit absolute accuracy. History and CSV
use the recorded timestamps directly. A new motor telemetry packet stores
the FC RPM values in `reportedRpm` (`reported_rpm` in CSV). This field stays
empty between updates. The regular RPM trace holds the accepted value.
The default 28 s profile displays all points at both 50 and 100 Hz.
The **Smooth** slider affects the chart and its readouts only. At 0 it
draws straight segments. The default ±1 draws a smooth curve through
each reading. At ±2 through ±10 a centered Gaussian average rounds
peaks, using up to the selected number of readings on each side.
Each pair is balanced by elapsed time to preserve linear ramps.
The window shrinks at gaps, command edges and trace ends. Timestamps
and axis ranges stay fixed. Use 0 or ±1 to inspect raw peaks and onset.
The chart holds the previous reading across a throttle step until the next
observation and leaves gaps blank. The crosshair follows the drawn curve.
Pin it and move the pointer to inspect the displayed values at sample times. The small
bubble shows the sample time and signed Δt relative to the pin. Percent
change uses the same run, motor and metric at the pinned time as its
reference. Missing or zero reference values show a dash.
The recording and exports contain no interpolated points.

Each source retains its own timestamp:

- Battery voltage, current, and power use `batteryTimeMs`.
- Thrust and efficiency use `hxTimeMs`, mapped from the FC readout timestamp
  during acquisition.
- RPM and ESC temperature use `motorTelemetryTimeMs`.
- Throttle uses the recorded browser dispatch time (`commandIssuedMs`),
  falling back to the scheduled sample time (`t`) in older logs.
  The FC may apply the command later.

The charts plot each series on its applicable source time. CSV exports include
`acquired_time_ms` and these per-source times, along with
`esc_telemetry_invalid_pct` and `esc_telemetry_rejected`.

A run records its achieved sample rate from the acquisition timestamps and
shows the longest gap between consecutive samples. The achieved rate can be
lower than the requested rate when the serial task, USB link, or browser
cannot service every slot. History shows the number of completed command writes
against the planned count. The JSON `playback` field also reports the maximum
dispatch delay among those commands. USB latency, page stalls and FC timing
can all affect delivery. The application cannot measure when the ESC acted
on a command. Keep a physical power cutoff available.

### Sensor validity

HX711 readings are accepted only when the amplifier is configured, the sample
is fresh, the reading is not saturated, and calibration is valid. A
configured HX711 only means the GPIO driver initialized; it does not prove that
the load cell is producing conversions.

ESC telemetry uses Betaflight's rolling invalid-packet percentage plus
per-motor plausibility checks. An isolated implausible spike is held at the
last accepted value and flagged. Repeated new values and rises during a
commanded throttle increase are accepted. A degraded link, a held value, or a
50% invalid-packet indication appears in the header and is retained in the
export.

Timestamping and holding cannot change sensor physics. An HX711 at 10 SPS
physically produces a conversion about every 90 ms. ESC telemetry is polled at
up to 50 Hz, so a 100 Hz trace can show that held value as steps. Thrust can
still lag RPM after timestamps are aligned because the motor has inertia, the
cell and stand deflect, and the mechanical load path settles after electrical
current rises.

## Reading the charts and exports

The chart can display throttle, voltage, current, power, thrust, efficiency,
RPM, and ESC temperature together. Missing measurements stay empty; the
application does not invent a value. Both the live and history graphs share
the same hover crosshair, colored measurement keys, click-to-pin readout,
nearest-sample free-pointer bubble, horizontal wheel zoom, **Reset view**, and
0–10 **Smooth** slider. The history page reserves its run
comparison area above the saved-run list so selecting runs does not move the
list down into the page. RPM is shown in kRPM on the bench and charts while
stored and exported values remain in RPM.

- **Holes in a trace** usually mean the underlying sensor value is missing or
  invalid: no HX711 sample, stale HX711 data, saturation, missing calibration,
  missing ESC telemetry, or no usable power value for efficiency.
- **A zero efficiency value** is different from a hole. Efficiency with valid
  thrust and power below about 2 W is faded toward zero because small,
  quantized current readings make g/W meaningless near idle.
- **Efficiency spikes at the start of a ramp** are primarily a low-power
  division problem. The chart pairs thrust with the latest power reading
  at or before the load-cell timestamp and fades efficiency from 0.5 W
  to 2 W. The curve setting leaves both inputs unchanged.
- **A stair-stepped trace** can be the command/logging grid, the HX711's
  10/80 SPS conversion rate, or held 50 Hz ESC telemetry. It is not always an
  electrical problem. Compare the curve with the achieved rate and source
  timing before changing wiring.
- **A clean sweep at 50 Hz** needs both a dense enough throttle curve and
  enough FC serial service capacity. Raising only the log rate while leaving
  the serial task at 100 Hz creates gaps rather than useful extra detail.

The saved-run summary uses +/-100 ms around the midpoint of the last
full-throttle hold in the profile, averaging thrust, current, and power before
calculating efficiency. If the profile has no usable full-throttle hold, it
falls back to the peak-thrust sample. Use individual time samples, not only the
summary tile, when comparing transient behavior.

Run and profile JSON includes the profile, equipment notes, FC identity, and
calibration snapshot. CSV uses fixed stored units; display-unit changes do not
alter the logged values. Simulated runs are explicitly marked.

## What this bench investigation established

The final bench setup is not just "plot the sensors." It required separating
electrical noise, analog filtering, digital filtering, sampling capacity,
mechanical delay, and display calculation.

| Finding | What it means in practice |
| --- | --- |
| Serial capacity is part of the measurement setup. | A 50 Hz sample contains several MSP requests. The default 100 Hz serial task handles one MSP command per service tick and is not enough for the full 50 Hz workload. Batch sample requests, limit outstanding motor writes and select a 500 Hz serial task where supported. Achieved rate and longest gap are recorded because a requested rate is not a guarantee. |
| Current-meter roughness can originate before Betaflight's filter. | A slow `ibat_lpf_period` smooths an already poor signal. On the tested AIO, C29 (100 nF) was identified in the schematic directly from the INA186 output to ground, far above the amplifier's roughly 1 nF direct-capacitive-load limit. Removing C29 improved the reading, and a series-isolated RC filter improved it further. The amplifier datasheet and the actual board population matter more than a board's published schematic. |
| Disarmed battery detection can interrupt current on a 1S bench. | A voltage rebound after the previous step can enter the USB voltage band. Betaflight can clear its cell count while still delivering valid voltage and HX data. See the battery detection check below. |
| Load-cell timing has a physical floor. | HX711 conversions take about 90 ms at 10 SPS and are faster at 80 SPS when supported. Source timestamps align the samples, but mechanical thrust still lags electrical current and RPM. A stiff guided mount and a higher HX711 rate reduce the lag; firmware timing cannot eliminate it. |
| Low-power efficiency is numerically unstable. | Betaflight reports current in 0.01 A steps, so near idle a tiny change in power produces a large change in g/W. The chart fades low-power efficiency to zero to make the useful part readable. A missing thrust or power sample remains a hole; a hardware fault must be fixed at the sensor or wiring. |
| Two AIOs are not interchangeable voltage references. | Boards of the same general family can differ in voltage divider and scale, sense tap location, input filtering, bulk capacitance, battery leads, and board revision. Compare `diff`, calibration, external-meter readings, and the actual power path before calling a voltage curve a board defect. A spike after throttle cut can come from bus inductance or regeneration at the sense point, not just the ADC. |
| Measurement and safety are separate problems. | A clean trace does not protect the bench. Keep a physical cutoff, use restrained hardware, and treat USB-disconnect motor stop as a firmware feature with a version requirement, not as the primary safety mechanism. |

### Battery detection check

On a disarmed FC the 5 Hz battery alert task calls `batteryUpdatePresence`.
With default settings a stable filtered voltage above 4.30 V through 6.00 V
is classified as USB power. The stability test uses a rolling history, so
the result depends on where a 200 ms check falls during rebound. When the
cell count becomes zero, `batteryUpdateCurrentMeter` clears the reported
meter and skips the ADC refresh. Its filter retains its previous state until
detection resumes. A single detection loss can extend into the next load
step even after voltage has fallen. Forcing a cell count does not bypass
this presence check. Betaflight assigns the forced value only once a
battery is detected. Disabling the battery alert task also stops the presence
checks needed to initialize current sensing. Changing the detection threshold
can make USB power look like a battery. **FC Features** leaves the battery
alert and voltage threshold settings unchanged.

Use `cellCount`, `batteryState` and `reportedCurrent` from the same MSP
battery reply to verify this mechanism. Missing battery intervals leave
current, power and efficiency blank. Verify actual voltage at the FC pads and check
the supply's ability to absorb regenerative braking energy before further
powered testing. Avoid masking an overvoltage by raising battery limits.
If the FC still reports a present battery throughout the dropout, scope the
current sensor output and ADC input together.

The comparison between `Lucid-AIO_HM-1202.5-11k_HQ-3522` and
`FE-GWING-AIO_HM-1202.5-11k_HQ3522` showed different voltage sag and
throttle-cut spike behavior. The record documents that observation and the
configuration checks above; it does not establish a single circuit-level root
cause for the difference.

## Hardware troubleshooting guide

### First steps for any bad measurement

Before changing several things at once:

1. Stop the motors and remove the load. Keep the physical cutoff available.
2. Fix one subsystem at a time: USB/serial, battery voltage/current, HX711,
   ESC telemetry, or mechanical stand.
3. Compare the FC reading with an independent meter or oscilloscope where
   possible.
4. Make one wiring or configuration change, reboot if required, recalibrate if
   the scale or sensor changed, and run the same profile again.
5. Record the requested rate, achieved rate, longest gap, and any telemetry
   validity indication with the result.

### Connection, USB, and serial link

| Symptom | Likely causes | What to check | Fix |
| --- | --- | --- | --- |
| The FC port is not listed | Another application owns the port; charge-only cable; bad hub or port; browser not supported; permissions | Close Betaflight Configurator and other serial tools. Try the direct USB port with a known data cable. Use desktop Chrome or Edge. | Use one owner of the port. Reconnect the FC and select the port again. Remove hubs and retry with a short data cable. |
| The connection drops during a run | Loose USB connector or cable, insufficient USB power, motor-current brownout/EMI, hub or extension | Wiggle-test the connector with motors stopped. Check whether the FC resets only under ramp load. Try a different direct USB port/cable. | Secure the connector, use a short direct cable, isolate or improve the FC supply, and reroute power/ground wiring away from USB. Keep a power cutoff available. |
| 50 Hz logs show gaps or a lower achieved rate | Default 100 Hz serial task, USB latency, browser hidden, too many requests, CPU overload | Read the reported achieved rate and longest gap. Inspect `serial_update_rate_hz`, page visibility, CLI state, and enabled hardware. | Set `serial_update_rate_hz=500`, save, and reboot. Keep the page visible. Start with 25 Hz logging. Do not assume 2000 Hz is sustainable on an F405. |
| The FC holds motor output after USB/browser loss | Betaflight older than 2026.12.1; no physical cutoff | Check the FC version on the connection banner. Keep the stand restrained. | Update Betaflight where possible. On older builds never rely on USB loss to stop the motors. Use the physical cutoff. |
| CLI and live telemetry conflict | Two browser tabs or another program hold the port; CLI pauses telemetry by design | Close other serial owners. Reconnect after closing the CLI. | Use one serial session at a time. Reboot after CLI changes that require it. |
| The log is fine at idle but becomes unreliable only at high throttle | Current draw causes supply droop or EMI; serial line is electrically unstable under load | Compare with motors stopped. Check FC 5 V/BEC and battery connector during the ramp. Inspect for reset flags or USB re-enumeration. | Fix the power path and grounding first: connector, leads, BEC, local decoupling. Do not mask it by lowering the log rate. |

### Voltage and current sensing

| Symptom | Likely causes | What to check | Fix |
| --- | --- | --- | --- |
| Current is rough, sawtoothed, or much noisier than on another board | Large capacitor directly on the INA186 output; wrong RC topology; long or high-impedance signal path; poor ground; bad solder; board noise | Identify the current amplifier and its output/ADC node. Compare the populated board with the schematic and amplifier datasheet. Scope the amplifier output and ADC input while current changes. | Remove a capacitor that sits directly from the amplifier output to ground. If filtering is required, use the series-isolated form `1 k -> ADC node`, with `100 nF` from that node to ground. Keep the sense path short and referenced to a clean ground. Recalibrate afterward. |
| Current is still rough with `ibat_lpf_period=10` | The 1 Hz software filter is hiding rather than curing the electrical noise; sensor output oscillation or poor wiring remains | Temporarily set `ibat_lpf_period=1` for diagnosis and compare the unfiltered-looking response. Check the amplifier supply, ground, output loading, and solder joints. | Repair the analog side. Return the filter to the value appropriate for the measurements; do not use a very fast filter as a permanent substitute for a clean signal. |
| Current lags every throttle step by a similar amount | Normal Betaflight PT1 filtering; too slow a configured period | Confirm the actual `ibat_lpf_period`. Test with period `1` as a diagnostic. If every step shrinks by the same amount, the filter is contributing. | Tune the filter to the measurement need. Do not lower it blindly: that also exposes more noise. If the current sensor is accurate, calibrate and document the setting. |
| A late ramp stays near zero current while voltage is already sagging | Disarmed battery detection lost on the previous voltage rebound, or a sensor/ADC fault | Check for zero cells or battery state 3 and inspect the preceding voltage spike. If detection stayed valid, measure the amplifier output, ADC input and reference. | Verify supply sink capability and braking transients first. Discard affected power and efficiency data. |
| Current is always zero or does not change with load | `current_meter` set to none/virtual/wrong source; missing sensor connection; ADC pin mismatch; amplifier unpowered or damaged; current below offset | Read `current_meter`, `battery_meter`, and `diff`. Compare the ADC voltage with no load and with a modest external load. Check the external meter at the same time. | Select the board's real current source, repair the sensor/ADC connection, set the correct offset, and calibrate `ibata_scale`. If the amplifier output is pinned at a rail, inspect supply, shorts, and damage. |
| Current calibration is wrong at the top or bottom of the range | Scale error, offset error, wrong current source, resistor/amplifier build mismatch | Measure a low-current zero/offset point and a steady moderate/high-current point with a suitable external meter. | Apply `ibata_offset` at zero and `ibata_scale` at a meaningful loaded current. Recheck at a second operating point. Do not calibrate gain using only the tiny low-throttle reading. |
| Voltage sags much less or much more on one AIO | Different divider/scale, sense tap, filter, bulk capacitance, lead/connector drop, or actual power path | Put the same battery, leads, and load condition on both boards. Measure battery-pad voltage with a meter/scope and compare the FC value. Read `diff` and compare `vbat_scale`, `vbat_divider`, `vbat_multiplier`, and `vbat_display_lpf_period`. | Calibrate each board separately. Fix the power path or sense tap if the external reading differs at the same physical point. Treat the boards as different hardware revisions/configurations, not interchangeable sensors. |
| Voltage spikes upward or rings when throttle is cut | Inductive kick from battery/ESC leads, regeneration, insufficient local bulk capacitance, or a sense tap far from the actual bus | Scope battery pads and the FC voltage-sense node during a clean throttle cut. Check connector seating, lead length, and capacitor polarity/rating. | Shorten and route the high-current loop. Add appropriately rated bulk capacitance near the ESC/battery input if needed. Move/clean the sense path. Do not use a higher software filter as the only fix. |
| Voltage is clean but power is wrong | Current scale/source wrong; voltage and current are sampled from different streams or different events | Check external voltage and current simultaneously, then compare `vbat_scale`, `ibata_scale`, and current source. Inspect the chart at a known steady load. | Fix whichever measured quantity is wrong, then recheck power. Remember that voltage and current in one UI sample are queued serial replies, not one simultaneous analog instant. |
| Current or voltage looks stepped at low values | Normal ADC/firmware quantization (current is reported in centiamps) and slow filter settings | Compare with an external meter and a steady load. | Do not chase a single 0.01 A step as noise. Use a higher stable load for calibration and efficiency comparison. |

### HX711 and load cell

| Symptom | Likely causes | What to check | Fix |
| --- | --- | --- | --- |
| Firmware reports no HX711 support | Standard Betaflight build; feature disabled; wrong build | Check the connection banner and firmware build. Review the [firmware guide](../firmware/README.md). | Install the `ENABLE_HX711=1` build (the branch documentation may still accept legacy `USE_HX711`). |
| HX711 is not configured or no conversion arrives | Unassigned or identical `HX711_SCK`/`HX711_DOUT`, occupied pin, no reboot, swapped clock/data, missing ground, 5 V logic, missing excitation | Check `resource` output, continuity from HX711 SCK to `HX711_SCK`, DOUT to `HX711_DOUT`, 3.3 V-compatible logic, common ground, and module power/excitation. Reboot after assignment. | Assign two free GPIOs, wire clock/data correctly, correct the logic/ground, and reboot. If the module has no conversion, test it on a known-good wiring setup before changing FC code. |
| Configured but thrust is stale, unstable, or absent | No fresh conversion, DOUT stuck, inadequate excitation, bad connector, unsupported RATE wiring, saturation | Look at raw counts, sequence/freshness, and saturation. Confirm the cell and module are connected and the RATE pin matches the intended 10/80 SPS mode. | Fix excitation, ground, DOUT/SCK, and connectors. Keep motors stopped for tare/calibration. Do not treat a configured flag as proof of a sample. |
| Raw counts sit at the positive or negative limit | Mechanical overload/preload, cell wired wrong, excitation missing, bent stand, or excessive side load | Unload the stand and inspect the cell, mount, wiring, and excitation. Confirm the cell is rated for the expected thrust. | Remove the preload/overload, fix the load path and cell wiring, and replace a damaged cell if its zero/span has shifted or it remains saturated unloaded. |
| Tare fails or calibration is rejected | Stand vibrating, motors running, sample count too low, load changing, saturation, or noise | Stop motors, settle the stand, wait for fresh distinct samples, and observe raw counts before applying the known mass. | Re-tare on a quiet stand. Apply a stable known load large enough to produce a clear count change. Check mounting and wiring. If 80 SPS is too noisy, use 10 SPS or stiffen/isolate the mount. |
| Load-cell readings drift | Temperature warm-up, creep, loose fasteners, cable strain, amplifier drift, excitation instability, or a flexing mount | Compare unloaded raw counts over time. Move cables and fasteners without applying load. Check that the cell is supported as designed. | Let the setup warm up, strain-relieve the wiring, tighten the mount, and re-tare before a run. Replace a damaged cell or unstable amplifier. |
| Thrust lags current or RPM during a ramp | HX711 conversion time, mechanical compliance, motor inertia, loose stand, damping, or excessive filtering/mount flex | Compare `hxTimeMs` and `batteryTimeMs`. Test a stationary step load. Measure conversion rate. Inspect the mount for movement. | Use 80 SPS when supported and mechanically quiet enough. Stiffen and guide the load path, remove loose joints and cable tension, and accept that a real mechanical lag cannot be erased by software. |
| Thrust appears to rise before the command is sent | Mechanical release of preload, stand recoil, a swinging arm, vibration, or a tare captured with the cell already loaded | With motors stopped, press/release the stand and watch raw thrust. Check whether the arm rests against a stop or cable and whether tare was captured under load. | Remove preload and stops in the thrust path. Make the mount rigid in the thrust direction and re-tare on a settled stand. Treat an early thrust rise as a physical signal until proven otherwise. |
| 80 SPS is much noisier than 10 SPS | Higher HX711 conversion rate has more raw noise; longer or unshielded wiring picks up motor noise; cell mounting is resonant | Compare stable unloaded and loaded readings at both rates. Move signal wires away from motor phases. | Use 10 SPS when the slower response is acceptable. At 80 SPS, tighten the mount, shorten/twist sensor leads, and separate them from power wiring. |
| Thrust polarity or units look reversed/wrong | Calibration sign, wrong known mass entry, or display-unit change | Check raw counts get larger or smaller under a known positive load and review the calibration snapshot. | Re-tare and recalibrate with the known mass in the selected unit. Either cell polarity is accepted; the stored log remains in grams. |

### Motor, ESC, and telemetry

| Symptom | Likely causes | What to check | Fix |
| --- | --- | --- | --- |
| Connection rejects motor outputs | Reversible/3D or inverted DShot configuration; unsupported protocol | Review the FC's motor protocol and configuration. | Use conventional, non-inverted DShot150, DShot300, or DShot600 for the bench. |
| A selected motor does not respond | Remapped resource, wrong output selected, ESC not powered/initialized, broken signal or ground, motor mechanical bind | With propellers removed, check the FC resource map, ESC power/signal, and motor freely turning by hand. Use a manual test only under controlled conditions. | Restore the correct motor resources, repair the ESC signal/ground, clear the mechanical bind, and re-test at low throttle with a cutoff. |
| RPM or ESC temperature is missing | ESC/telemetry mode not supported; DShot telemetry link not connected; ESC not sending EDT; wrong motor selection | Check Betaflight motor-telemetry capability, ESC documentation/settings, and whether any motor reports values. | Enable supported bidirectional/extended DShot telemetry, repair the telemetry connection, and select the motors that are actually installed. |
| RPM or temperature is plausible at idle then freezes or spikes | Invalid packets, long bench wiring, DShot noise, poor ground, low telemetry refresh, or an ESC sensor fault | Check `esc_telemetry_invalid_pct`, `esc_telemetry_rejected`, and whether the value holds between ESC polls. Compare a lower DShot rate. | Shorten/route signal wiring, ensure common ground, lower DShot speed if needed, and repair the ESC telemetry connection. A held isolated spike is flagged rather than plotted as a fresh value. |
| RPM/temperature looks stepped at 100 Hz | ESC telemetry is polled at up to 50 Hz and the last value is held; this is expected sampling | Check reported_rpm for fresh replies every 20 ms. | Use battery/current/HX711 for fast transient work. Held values do not represent fresh readings. |
| RPM or temperature steps do not follow throttle | ESC telemetry is stale/degraded, motor is not actually accelerating, or invalid packets are being rejected | Inspect throttle/current and external motor behavior. Check invalid percentages and telemetry header status. | Fix the telemetry link or ESC configuration. If the motor itself is not accelerating, stop and diagnose the mechanical/electrical drive before collecting data. |
| ESC gets hot during a bench run | Stall/side load, bearing bind, wrong motor timing, excessive current, no airflow, or a too-long high-power hold | Stop at the first unexpected temperature rise. Check that the motor spins freely and current is sane for the commanded load. | Correct the mechanical problem, use a shorter/less aggressive profile, add appropriate cooling, and do not run an overheating ESC unattended. Temperature is reported at low telemetry rate, not instantly. |

### Stand, power path, and board setup

| Symptom | Likely causes | What to check | Fix |
| --- | --- | --- | --- |
| Thrust and current oscillate together | Loose stand, flexible load arm, undamped motor mount, prop/rotor imbalance, or a resonance | Touch nothing while watching the stand; inspect play in mounts, guides, and brackets. Compare a low stable throttle with a ramp. | Brace the stand, remove play, stiffen the load path, and repair bent/imbalanced rotating hardware. Use vibration isolation only if it does not make thrust lag worse. |
| Thrust reads low, high, or changes with motor angle | Side load, cable/connector weight, off-axis push, rubbing guide, or a load cell mounted outside its intended direction | Apply a known load along the motor thrust axis and inspect the guide for rubbing. | Align the thrust axis through the cell, remove friction/side loads, and strain-relieve every wire. Re-tare and recalibrate. |
| FC or USB resets under load | Sagging supply, loose battery/ground, BEC overload, backfeed between USB and external supply, insufficient bulk capacitance | Measure the battery and FC rails during the ramp. Check connector temperature and voltage drop. Review whether USB and an external BEC are feeding the FC together. | Fix the connector/leads, use a supply arrangement permitted by the FC design, and add appropriate local decoupling. Do not parallel an unisolated external supply into the USB/FC 5 V rail without knowing the board can tolerate it. |
| Battery or connector gets hot | Insufficient connector/lead rating, poor crimp, wrong battery rating, stalled motor, or excessive profile current | Stop and let it cool. Measure connector voltage drop and compare current with the external meter. | Replace undersized/damaged connectors and leads, use a suitable battery, repair the motor/ESC fault, and shorten the high-current path. |
| New firmware or cleanup breaks previously working pins | Wrong target selected, custom remap overwritten, HX711 resource collision, serial-task setting forgotten after reboot | Read `resource`, `diff`, and the FC banner. Compare with the backup taken before cleanup. | Restore the pins/configuration from `diff all`, reboot, and re-run only when the correct resources are shown. Keep bench-only changes identifiable so they can be reverted. |
| Calibration or saved runs disappear | Browser site data cleared, different origin, different browser/profile, or a different FC UID | Check browser/origin and the FC UID. Import any exported JSON. | Repeat tare/calibration and export important runs/calibration snapshots. This is browser state, not an FC hardware fault. |

## Repeatable bring-up checklist

Use this sequence whenever a board, sensor, harness, or firmware changes:

1. Remove propellers, restrain the stand, and put the physical cutoff within
   reach.
2. Verify Betaflight version, board target, DShot mode, and motor resources.
3. Back up the FC with `diff all`.
4. Wire and assign the HX711 only if thrust is required. Verify 3.3 V logic,
   common ground, and a free unique SCK/DOUT pair; then reboot.
5. Inspect the voltage/current sensing path. Check for direct capacitance on
   the current amplifier output and verify any RC filter has its resistor on
   the amplifier side.
6. Connect the FC over direct USB, close other serial applications, and
   confirm the achieved serial task setting.
7. Start with 25 Hz logging. On supported boards select
   `serial_update_rate_hz=500`, save and reboot before checking throughput.
8. Tare the empty load cell, then calibrate with a known mass.
9. Calibrate voltage and current against an external meter at zero/offset and
   at a meaningful steady load.
10. Run a short, low-throttle profile with no load or with the intended safe
    stand setup. Confirm the trace moves in the expected direction and no
    sensor is stale, saturated, or held.
11. Run the actual profile. Record achieved rate, longest gap, invalid
    telemetry percentage, firmware identity, and equipment notes.
12. Export the run JSON/CSV before changing origins or clearing browser data.
13. Restore the normal-flight FC configuration and reboot when bench testing is
    complete.
