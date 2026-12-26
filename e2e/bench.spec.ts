import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import type { Run } from "../src/types";
test("a missed log rate links to the serial option without enabling it", async ({
  page,
}) => {
  await page.goto("");
  await expect(page.locator(".rate-hint")).toHaveCount(0);
  await page.locator("input[type=file]").setInputFiles({
    name: "short.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        version: 1,
        id: "rate",
        state: "complete",
        startedAt: new Date().toISOString(),
        notes: "",
        selected: [0],
        identity: {
          name: "FC",
          version: "2026.12.1",
          api: "1.49",
          motorCount: 1,
        },
        profile: {
          id: "short",
          version: 2,
          name: "short",
          description: "",
          points: [
            { id: "a", timeMs: 0, throttle: 0 },
            { id: "b", timeMs: 200, throttle: 0 },
          ],
        },
        sampleRateHz: 25,
        achievedSampleRateHz: 20,
        samples: [0, 50, 100, 150].map((t) => ({
          t,
          throttle: 0,
          outputs: [1000],
        })),
      }),
    ),
  });
  const rate = page.locator(".rate-low");
  await expect(rate).toHaveText("20.0 Hz achieved");
  await expect(page.locator(".rate-hint")).toContainText(
    "Recorded 4 of 5 samples",
  );
  await expect(rate).toHaveCSS("color", "rgb(255, 163, 71)");
  await page.getByRole("button", { name: /Raise the serial/ }).click();
  const option = page.getByRole("checkbox", { name: "Serial task (Hz)" });
  await expect(option).toBeFocused();
  await expect(option).not.toBeChecked();
});
test("Calibration dev mode extends only the session log rate", async ({
  page,
}) => {
  await page.goto("");
  const logRate = page.getByLabel("Log rate", { exact: true });
  const calibration = page.getByRole("button", {
    name: "Calibration",
    exact: true,
  });
  const bench = page.getByRole("button", { name: "Test bench", exact: true });
  const dev = page.getByRole("button", { name: "Dev mode" });
  await expect(dev).toBeVisible();
  await dev.click();
  await expect(logRate).toHaveAttribute("max", "100");
  await dev.click();
  await logRate.fill("35");
  await calibration.click();
  await expect(dev).toHaveAttribute("aria-pressed", "false");
  await dev.click();
  await expect(dev).toHaveAttribute("aria-pressed", "true");
  await bench.click();
  await expect(logRate).toHaveAttribute("max", "100");
  await expect(logRate).toHaveValue("35");
  await logRate.fill("75");
  await expect(page.getByTestId("log-sample-count")).toHaveText(
    "2,100 samples",
  );
  await logRate.press("End");
  await expect(logRate).toHaveValue("100");
  await expect(page.getByTestId("log-sample-count")).toHaveText(
    "2,800 samples",
  );
  await calibration.click();
  await dev.click();
  await bench.click();
  await expect(logRate).toHaveAttribute("max", "50");
  await expect(logRate).toHaveValue("35");
  await calibration.click();
  await dev.click();
  await bench.click();
  await logRate.fill("95");
  await page.reload();
  await expect(logRate).toHaveAttribute("max", "50");
  await expect(logRate).toHaveValue("35");
});
test("simulator, profile editing, run, history, calibration and exports", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("");
  await expect(page.getByRole("heading", { name: "Test bench" })).toBeVisible();
  await page.getByRole("button", { name: "Try simulator" }).click();
  await expect(
    page.getByText("Virtual CLRACINGF4", { exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Show Throttle", { exact: true })).toBeChecked();
  await expect(
    page.getByLabel("Show Efficiency", { exact: true }),
  ).toBeChecked();
  await expect(page.getByLabel("Show Voltage", { exact: true })).toHaveCSS(
    "color",
    "rgb(255, 87, 87)",
  );
  const logRate = page.getByLabel("Log rate", { exact: true });
  const sampleCount = page.getByTestId("log-sample-count");
  const logRateReading = page.locator(".log-rate-reading");
  await expect(logRate).toHaveValue("25");
  await expect(logRateReading).toHaveText("Log rate: 25Hz / 40 ms");
  await expect(sampleCount).toHaveText("700 samples");
  await expect(logRate).toHaveAttribute("min", "5");
  await expect(logRate).toHaveAttribute("max", "50");
  await expect(logRate).toHaveAttribute("step", "5");
  const preRunTare = page.getByRole("checkbox", {
    name: "Tare load cell before run",
    exact: true,
  });
  await expect(preRunTare).toBeChecked();
  await preRunTare.uncheck();
  await expect(preRunTare).not.toBeChecked();
  await logRate.focus();
  await logRate.press("End");
  await expect(logRate).toHaveValue("50");
  await expect(logRateReading).toHaveText("Log rate: 50Hz / 20 ms");
  await expect(sampleCount).toHaveText("1,400 samples");
  await logRate.press("Home");
  await expect(sampleCount).toHaveText("140 samples");
  await logRate.press("ArrowRight");
  await logRate.press("ArrowRight");
  await logRate.press("ArrowRight");
  await expect(logRate).toHaveValue("20");
  await expect(logRateReading).toHaveText("Log rate: 20Hz / 50 ms");
  await expect(sampleCount).toHaveText("560 samples");
  await page
    .getByRole("combobox", { name: "Throttle profile", exact: true })
    .click();
  await page
    .getByRole("option", { name: "0 → 100 → 0 sweep", exact: true })
    .click();
  await expect(sampleCount).toHaveText("240 samples");
  await page.getByLabel("Point 2 time").fill("0.5");
  await page.getByLabel("Point 3 time").fill("1");
  await page
    .getByRole("combobox", { name: "Throttle profile", exact: true })
    .fill("Smoke sweep");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByLabel("Bench is secured and ready.").check();
  const clock = page.waitForEvent("worker", (worker) =>
    worker.url().includes("playback.worker"),
  );
  await page.getByRole("button", { name: /Run profile/ }).click();
  await clock;
  await expect(page.getByText("Profile complete", { exact: true })).toBeVisible(
    { timeout: 15000 },
  );
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "CSV", exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/\.csv$/);
  const json = page.waitForEvent("download");
  await page.getByRole("button", { name: "JSON", exact: true }).click();
  const run: Run = JSON.parse(
    await readFile(await (await json).path(), "utf8"),
  );
  expect(run.playback).toMatchObject({ clock: "worker", commandHz: 100 });
  expect(run.playback!.commandCount).toBeGreaterThan(run.samples.length);
  expect(run.playback!.commandCount).toBeLessThanOrEqual(100);
  expect(run.samples.every((s) => Number.isFinite(s.commandIssuedMs))).toBe(
    true,
  );
  expect(run.samples.find((s) => s.t === 500)?.throttle).toBe(100);
  // A completed run must no longer own the manual stop button.
  await page.getByLabel("Bench is secured and ready.").check();
  const slider = page.getByLabel("Motor 1 throttle");
  await slider.fill("50");
  await expect(page.locator(".stats")).toContainText("5.67");
  await page
    .getByRole("button", { name: "STOP ALL MOTORS", exact: true })
    .click();
  await expect(slider).toHaveValue("0");
  await expect(page.locator(".stats")).toContainText("0.15");
  await page.getByRole("button", { name: "Run history" }).click();
  await expect(page.getByText("complete", { exact: true })).toBeVisible();
  await expect(page.getByText(/Hz achieved/)).toBeVisible();
  await page.getByRole("checkbox", { name: /Overlay/ }).check();
  await expect(page.getByText("Run comparison")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Run history" }).click();
  await expect(page.getByText("complete", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Try simulator" }).click();
  await page.getByRole("button", { name: "Calibration", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Load cell" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Voltage & current" }),
  ).toBeVisible();
  const voltageCalibration = page
    .locator(".meter-calibration")
    .filter({ hasText: "Voltage" });
  await voltageCalibration.getByLabel("Measured voltage").fill("17");
  await expect(
    voltageCalibration.locator(".meter-scale-info dd").last(),
  ).toHaveText("111");
  await voltageCalibration
    .getByRole("button", { name: "Apply voltage scale" })
    .click();
  await expect(page.getByText("Voltage scale saved: 111")).toBeVisible();

  await page.getByLabel("Bench is secured and ready.").check();
  const reverseMotor1 = page.getByRole("button", {
    name: "Reverse motor 1 direction",
  });
  await expect(reverseMotor1).toHaveAttribute("aria-pressed", "false");
  await reverseMotor1.click();
  await expect(reverseMotor1).toHaveAttribute("aria-pressed", "true");
  await expect(reverseMotor1).toContainText("REV");
  await expect(
    page.getByText("M1 direction reversed", { exact: true }),
  ).toBeVisible();
  const calibrationSlider = page.getByLabel("Motor 1 throttle");
  await calibrationSlider.fill("50");
  await expect(
    page.getByText("Manual M1 at 50%", { exact: true }),
  ).toBeVisible();
  const currentReading = page
    .locator(".meter-live-grid > div")
    .filter({ hasText: "FC current" });
  await expect(currentReading).toContainText("5.67");
  const currentCalibration = page
    .locator(".meter-calibration")
    .filter({ hasText: "Current" });
  await currentCalibration.getByLabel("Measured current").fill("6");
  await expect(
    currentCalibration.locator(".meter-scale-info dd").last(),
  ).toHaveText("378");
  await currentCalibration
    .getByRole("button", { name: "Apply current scale" })
    .click();
  await expect(page.getByText("Current scale saved: 378")).toBeVisible();
  await expect(currentReading).toContainText("6.00");
  await page
    .getByRole("button", { name: "STOP ALL MOTORS", exact: true })
    .click();

  await page.getByRole("button", { name: "Tare", exact: true }).click();
  await expect(
    page.getByText("Tare complete and saved", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Save", exact: true }),
  ).toHaveCount(0);
  const calibrate = page.getByRole("button", {
    name: "Calibrate",
    exact: true,
  });
  await expect(calibrate).not.toHaveClass(/primary/);
  await page.getByLabel("Known calibration load").fill("150");
  await expect(calibrate).toHaveClass(/primary/);
  await calibrate.click();
  await expect(
    page.getByText("Calibration complete and saved", { exact: true }),
  ).toBeVisible();
  await expect(calibrate).not.toHaveClass(/primary/);
  expect(errors).toEqual([]);
});
test("saved runs update history immediately and edit notes inline", async ({
  page,
}) => {
  await page.goto("");
  await page.getByRole("button", { name: "Try simulator" }).click();
  await page
    .getByRole("combobox", { name: "Throttle profile", exact: true })
    .click();
  await page
    .getByRole("option", { name: "0 → 100 → 0 sweep", exact: true })
    .click();
  await page.getByLabel("Point 2 time").fill("0.5");
  await page.getByLabel("Point 3 time").fill("1");
  await page.getByLabel("Notes").fill("Initial note");
  await page.getByLabel("Bench is secured and ready.").check();
  await page.getByRole("button", { name: /Run profile/ }).click();
  await expect(page.getByText("Profile complete", { exact: true })).toBeVisible(
    { timeout: 15000 },
  );
  const historyButton = page.getByRole("button", { name: "Run history" });
  await expect(historyButton.locator(".count")).toHaveText("1");
  await expect(historyButton).toHaveClass(/history-save-flash/);
  await historyButton.click();
  const row = page.locator(".run-row").first();
  await row.getByRole("button", { name: "Edit run notes" }).click();
  const field = row.getByLabel("Run notes");
  await expect(field).toHaveValue("Initial note");
  await field.fill("Updated bench note");
  await field.press("Enter");
  await expect(row.locator(".run-notes-trigger")).toContainText(
    "Updated bench note",
  );
  await page.reload();
  await page.getByRole("button", { name: "Run history" }).click();
  await expect(
    page.locator(".run-row").first().locator(".run-notes-trigger"),
  ).toContainText("Updated bench note");
});
test("stopping during tare never creates a run or starts the countdown", async ({
  page,
}) => {
  await page.goto("");
  await page.getByRole("button", { name: "Try simulator" }).click();
  await page.getByLabel("Bench is secured and ready.").check();
  await page.getByRole("button", { name: /Run profile/ }).click();
  await expect(page.getByText("TARING", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "STOP ALL MOTORS", exact: true })
    .first()
    .click();
  await expect(page.getByText("Emergency stop", { exact: true })).toBeVisible();
  await page.waitForTimeout(3500);
  await expect(
    page.getByText("● RECORDING", { exact: true }),
  ).not.toBeVisible();
  await page.getByRole("button", { name: "Run history" }).click();
  await expect(page.getByRole("checkbox", { name: /Overlay/ })).toHaveCount(0);
});

test("ESC telemetry follows the selected motors with numbered readings", async ({
  page,
}) => {
  await page.goto("");
  await page.getByRole("button", { name: "Try simulator" }).click();
  const stats = page.locator(".stats");
  const labels = stats.locator(".stat-label");
  await expect(labels).toHaveText([
    "Throttle",
    "Voltage",
    "Current",
    "Power",
    "Thrust",
    "Efficiency",
    "RPM",
    "ESC temp",
  ]);
  await expect(
    page.locator(".metric-selector label:not(.chart-smoothing)"),
  ).toHaveText([
    "Throttle (%)",
    "Voltage (V)",
    "Current (A)",
    "Power (W)",
    "Thrust (g)",
    "Efficiency (g/W)",
    "RPM (kRPM)",
    "ESC temp (°C)",
  ]);
  await expect(
    page.locator(".stat", { hasText: "RPM" }).locator(".stat-value"),
  ).toContainText("kRPM");
  await expect(page.getByLabel("Show ESC temp", { exact: true })).toBeChecked();
  await expect(page.getByLabel("Show RPM", { exact: true })).toBeChecked();

  await page.getByRole("button", { name: "M2", exact: true }).click();
  await expect(labels).toHaveText([
    "Throttle",
    "Voltage",
    "Current",
    "Power",
    "Thrust",
    "Efficiency",
    "RPM 1",
    "ESC temp 1",
    "RPM 2",
    "ESC temp 2",
  ]);
  await expect(page.getByLabel("Show ESC temp", { exact: true })).toBeChecked();
  await expect(page.getByLabel("Show RPM", { exact: true })).toBeChecked();

  await page.getByRole("button", { name: "M1", exact: true }).click();
  await expect(labels).toHaveText([
    "Throttle",
    "Voltage",
    "Current",
    "Power",
    "Thrust",
    "Efficiency",
    "RPM",
    "ESC temp",
  ]);
  await expect(labels.filter({ hasText: /^ESC temp 2$/ })).toHaveCount(0);
  await expect(labels.filter({ hasText: /^RPM 2$/ })).toHaveCount(0);

  await page.getByRole("button", { name: "M3", exact: true }).click();
  await expect(labels).toHaveText([
    "Throttle",
    "Voltage",
    "Current",
    "Power",
    "Thrust",
    "Efficiency",
    "RPM 2",
    "ESC temp 2",
    "RPM 3",
    "ESC temp 3",
  ]);
  await expect(labels.filter({ hasText: /^ESC temp$/ })).toHaveCount(0);
  await expect(labels.filter({ hasText: /^RPM$/ })).toHaveCount(0);

  await page.getByRole("button", { name: "M3", exact: true }).click();
  await page.getByRole("button", { name: "M2", exact: true }).click();
  await expect(page.getByLabel("Show ESC temp", { exact: true })).toHaveCount(
    0,
  );
});

test("history comparison notes pick order, hover deltas and peak snapshots", async ({
  page,
}) => {
  await page.goto("");
  await page.getByRole("button", { name: "Try simulator" }).click();
  await page
    .getByRole("combobox", { name: "Throttle profile", exact: true })
    .click();
  await page
    .getByRole("option", { name: "0 → 100 → 0 sweep", exact: true })
    .click();
  await page.getByLabel("Point 2 time").fill("0.5");
  await page.getByLabel("Point 3 time").fill("1");
  async function runWithNotes(notes: string) {
    await page.getByLabel("Notes").fill(notes);
    await page.getByLabel("Bench is secured and ready.").check();
    await page.getByRole("button", { name: /Run profile/ }).click();
    await expect(page.getByText("● RECORDING", { exact: true })).toBeVisible({
      timeout: 10000,
    });
    await expect(
      page.getByText("Profile complete", { exact: true }),
    ).toBeVisible({ timeout: 15000 });
  }
  await runWithNotes("Baseline prop");
  await runWithNotes("Race prop");
  await runWithNotes("Heavy prop");
  await page.getByRole("button", { name: "Run history" }).click();
  const rows = page.locator(".run-row");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText("Heavy prop");
  await expect(rows.nth(1)).toContainText("Race prop");
  await expect(rows.nth(2)).toContainText("Baseline prop");
  const comparison = page.locator(".history-comparison");
  const reservedChart = comparison.locator(".history-comparison-chart");
  await expect(comparison.locator(".empty-chart")).toBeVisible();
  const reservedBefore = await reservedChart.boundingBox();
  const firstRow = await rows.nth(0).boundingBox();
  const comparisonBox = await comparison.boundingBox();
  expect(reservedBefore).not.toBeNull();
  expect(firstRow).not.toBeNull();
  expect(comparisonBox).not.toBeNull();
  expect(comparisonBox!.y + comparisonBox!.height).toBeLessThanOrEqual(
    firstRow!.y,
  );
  for (let index = 0; index < 3; index++) {
    const summary = rows.nth(index).locator(".run-summary");
    await expect(summary).toContainText("Max thrust");
    await expect(summary).toContainText("Current @ max");
    await expect(summary).toContainText("Power @ max");
    await expect(summary).toContainText("Efficiency @ max");
    await expect(summary.locator("dd").nth(0)).toContainText(" g");
    await expect(summary.locator("dd").nth(1)).toContainText(" A");
    await expect(summary.locator("dd").nth(2)).toContainText(" W");
    await expect(summary.locator("dd").nth(3)).toContainText(" g/W");
  }
  const checks = page.getByRole("checkbox", { name: /Overlay/ });
  await checks.nth(0).check();
  await checks.nth(1).check();
  await checks.nth(2).check();
  await expect(rows.nth(0).locator(".overlay-order")).toHaveText("#1 solid");
  await expect(rows.nth(1).locator(".overlay-order")).toHaveText("#2 dashed");
  await expect(rows.nth(2).locator(".overlay-order")).toHaveText("#3 dotted");
  await expect(rows.nth(0)).toHaveCSS("outline-style", "solid");
  await expect(rows.nth(1)).toHaveCSS("outline-style", "dashed");
  await expect(rows.nth(2)).toHaveCSS("outline-style", "dotted");
  const reservedAfter = await reservedChart.boundingBox();
  expect(reservedAfter).not.toBeNull();
  expect(Math.abs(reservedAfter!.height - reservedBefore!.height)).toBeLessThan(
    1,
  );
  const chart = page.locator(".history-panel .chart canvas.live-canvas");
  await chart.scrollIntoViewIfNeeded();
  const box = await chart.boundingBox();
  expect(box).not.toBeNull();
  await chart.hover({
    position: { x: box!.width * 0.55, y: box!.height * 0.5 },
  });
  const tooltip = page.locator(".chart-tooltip");
  await expect(tooltip).toBeVisible();
  await expect(tooltip.locator(".tooltip-note")).toHaveText([
    "Heavy prop",
    "Race prop",
    "Baseline prop",
  ]);
  await expect(tooltip).toContainText("#1 base");
  await expect(tooltip).toContainText("#2 Δ");
  await expect(tooltip).toContainText("#3 Δ");
  await expect(tooltip).toContainText("Throttle (%)");
  await expect(tooltip).toContainText("ESC temp (°C)");
  await expect(
    tooltip.locator(".tooltip-table tbody small").first(),
  ).toHaveText(/^(?:[+-]?\d+\.\d%|—)$/);

  const historyChart = page.locator(".history-panel .chart");
  await chart.click({
    position: { x: box!.width * 0.55, y: box!.height * 0.5 },
  });
  await expect(historyChart).toHaveAttribute("data-pinned", "true");
  await expect(page.locator(".history-panel .chart-pin-shield")).toBeVisible();
  await page.mouse.move(
    box!.x + box!.width * 0.45,
    box!.y + box!.height * 0.42,
  );
  await expect(
    page.locator(".history-panel .chart-pointer-tooltip"),
  ).toBeVisible();
  await expect(page.locator(".history-panel .chart-pointer-delta")).toHaveText(
    /Δ (?:[+-]?[0-9.]+%|—) · Δt [+-]?[0-9.]+ ms/,
  );
  await page.locator(".history-panel .chart-pin-shield").click({
    position: { x: 12, y: 12 },
  });
  await expect(historyChart).not.toHaveAttribute("data-pinned", "true");

  await page.mouse.move(box!.x + box!.width * 0.55, box!.y + box!.height * 0.5);
  await page.mouse.wheel(0, -400);
  const reset = page
    .locator(".history-panel")
    .getByRole("button", { name: "Reset view", exact: true });
  await expect(reset).toBeVisible();
  await reset.click();
  await expect(reset).toHaveCount(0);

  const plotImage = () =>
    chart.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
  const beforeSmooth = await plotImage();
  const smoothing = page
    .locator(".history-panel")
    .getByRole("slider", { name: "Smooth sensor traces" });
  await expect(smoothing).toHaveValue("1");
  await smoothing.press("Home");
  await expect(smoothing).toHaveValue("0");
  await expect
    .poll(async () => (await plotImage()) !== beforeSmooth)
    .toBe(true);
  await smoothing.press("ArrowRight");
  await expect
    .poll(async () => (await plotImage()) === beforeSmooth)
    .toBe(true);

  await smoothing.press("End");
  await expect
    .poll(async () => (await plotImage()) !== beforeSmooth)
    .toBe(true);
  await smoothing.fill("1");

  const selectAll = page.getByRole("checkbox", {
    name: "Select all saved runs",
    exact: true,
  });
  await expect(selectAll).toBeChecked();
  await selectAll.uncheck();
  await expect(checks.nth(0)).not.toBeChecked();
  await expect(
    page.getByRole("button", { name: "Download selected CSV", exact: true }),
  ).toBeDisabled();
  const singleDownload = page.waitForEvent("download");
  await rows.nth(0).getByRole("button", { name: "CSV", exact: true }).click();
  expect((await singleDownload).suggestedFilename()).toBe("Heavy prop.csv");

  await selectAll.check();
  await expect(checks.nth(0)).toBeChecked();
  const downloads: string[] = [];
  page.on("download", (item) => downloads.push(item.suggestedFilename()));
  await page
    .getByRole("button", { name: "Download selected CSV", exact: true })
    .click();
  await expect
    .poll(() => downloads.filter((name) => name.endsWith(".csv")).sort())
    .toEqual(["Baseline prop.csv", "Heavy prop.csv", "Race prop.csv"]);
  await page
    .getByRole("button", { name: "Download selected JSON", exact: true })
    .click();
  await expect
    .poll(() => downloads.filter((name) => name.endsWith(".json")).sort())
    .toEqual(["Baseline prop.json", "Heavy prop.json", "Race prop.json"]);
});
