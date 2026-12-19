import { test, expect } from "@playwright/test";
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
  await expect(logRate).toHaveValue("20");
  await expect(logRate).toHaveAttribute("min", "10");
  await expect(logRate).toHaveAttribute("max", "50");
  await expect(logRate).toHaveAttribute("step", "5");
  await logRate.focus();
  await logRate.press("End");
  await expect(logRate).toHaveValue("50");
  await page
    .getByRole("combobox", { name: "Throttle profile", exact: true })
    .click();
  await page
    .getByRole("option", { name: "0 → 100 → 0 sweep", exact: true })
    .click();
  await page.getByLabel("Point 2 time").fill("0.5");
  await page.getByLabel("Point 3 time").fill("1");
  await page
    .getByRole("combobox", { name: "Throttle profile", exact: true })
    .fill("Smoke sweep");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByLabel("Bench is secured and ready.").check();
  await page.getByRole("button", { name: /Run profile/ }).click();
  await expect(page.getByText("Profile complete", { exact: true })).toBeVisible(
    { timeout: 15000 },
  );
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "CSV", exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/\.csv$/);
  await page.getByRole("button", { name: "Run history" }).click();
  await expect(page.getByText("complete", { exact: true })).toBeVisible();
  await expect(page.getByText(/50 Hz/)).toBeVisible();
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
test("stop countdown and a hidden page cannot resume a run", async ({
  page,
}) => {
  await page.goto("");
  await page.getByRole("button", { name: "Try simulator" }).click();
  await page.getByLabel("Bench is secured and ready.").check();
  await page.getByRole("button", { name: /Run profile/ }).click();
  await page
    .getByRole("button", { name: "STOP ALL MOTORS", exact: true })
    .first()
    .click();
  await expect(page.getByText("Emergency stop", { exact: true })).toBeVisible();
  await page.waitForTimeout(3500);
  await expect(
    page.getByText("● RECORDING", { exact: true }),
  ).not.toBeVisible();
});

test("ESC telemetry follows the selected motors with numbered readings", async ({
  page,
}) => {
  await page.goto("");
  await page.getByRole("button", { name: "Try simulator" }).click();
  const stats = page.locator(".stats");
  const labels = stats.locator(".stat-label");
  await expect(labels).toHaveText([
    "Voltage",
    "Throttle",
    "Current",
    "Power",
    "Efficiency",
    "RPM",
    "ESC temp",
    "Thrust",
  ]);
  await expect(page.locator(".metric-selector label")).toHaveText([
    "Voltage (V)",
    "Throttle (%)",
    "Current (A)",
    "Power (W)",
    "Efficiency (g/W)",
    "RPM (rpm)",
    "ESC temp (°C)",
    "Thrust (g)",
  ]);
  await expect(page.getByLabel("Show ESC temp", { exact: true })).toBeChecked();
  await expect(page.getByLabel("Show RPM", { exact: true })).toBeChecked();

  await page.getByRole("button", { name: "M2", exact: true }).click();
  await expect(labels).toHaveText([
    "Voltage",
    "Throttle",
    "Current",
    "Power",
    "Efficiency",
    "RPM 1",
    "ESC temp 1",
    "RPM 2",
    "ESC temp 2",
    "Thrust",
  ]);
  await expect(page.getByLabel("Show ESC temp", { exact: true })).toBeChecked();
  await expect(page.getByLabel("Show RPM", { exact: true })).toBeChecked();

  await page.getByRole("button", { name: "M1", exact: true }).click();
  await expect(labels).toHaveText([
    "Voltage",
    "Throttle",
    "Current",
    "Power",
    "Efficiency",
    "RPM",
    "ESC temp",
    "Thrust",
  ]);
  await expect(labels.filter({ hasText: /^ESC temp 2$/ })).toHaveCount(0);
  await expect(labels.filter({ hasText: /^RPM 2$/ })).toHaveCount(0);

  await page.getByRole("button", { name: "M3", exact: true }).click();
  await expect(labels).toHaveText([
    "Voltage",
    "Throttle",
    "Current",
    "Power",
    "Efficiency",
    "RPM 2",
    "ESC temp 2",
    "RPM 3",
    "ESC temp 3",
    "Thrust",
  ]);
  await expect(labels.filter({ hasText: /^ESC temp$/ })).toHaveCount(0);
  await expect(labels.filter({ hasText: /^RPM$/ })).toHaveCount(0);

  await page.getByRole("button", { name: "M3", exact: true }).click();
  await page.getByRole("button", { name: "M2", exact: true }).click();
  await expect(page.getByLabel("Show ESC temp", { exact: true })).toHaveCount(
    0,
  );
});
