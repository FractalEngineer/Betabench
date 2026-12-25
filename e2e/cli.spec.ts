import { test, expect } from "@playwright/test";

test("the live plot runs, resets on a run and holds until resumed", async ({
  page,
}) => {
  await page.goto("");
  await page.getByRole("button", { name: "Try simulator" }).click();
  await expect(page.locator(".chart-state")).toHaveText("LIVE");
  await expect(page.locator(".chart")).toBeVisible();
  await expect(page.locator(".chart canvas.live-canvas")).not.toHaveCount(0);
  const telemetryRate = page.locator(".telemetry-rate");
  await expect(telemetryRate).toHaveText(
    /^[1-9]\d*\.\d Hz telemetry · longest gap [1-9]\d* ms$/,
  );
  await expect(telemetryRate).toHaveAttribute("title", /displayed trace/);
  await page.getByRole("button", { name: "Stop the plot" }).click();
  await expect(page.locator(".chart-state")).toHaveText("HOLD");
  await expect(telemetryRate).toHaveText(
    /^[1-9]\d*\.\d Hz telemetry · longest gap [1-9]\d* ms$/,
  );
  await page.getByRole("button", { name: "Run the plot" }).click();
  await expect(page.locator(".chart-state")).toHaveText("LIVE");
  await page
    .getByRole("combobox", { name: "Throttle profile", exact: true })
    .click();
  await page
    .getByRole("option", { name: "0 → 100 → 0 sweep", exact: true })
    .click();
  await page.getByLabel("Point 2 time").fill("0.6");
  await page.getByLabel("Point 3 time").fill("1.2");
  await page.getByLabel("Bench is secured and ready.").check();
  await page.getByRole("button", { name: /Run profile/ }).click();
  await expect(page.locator(".chart-state")).toHaveText("REC");
  await expect(page.locator(".chart canvas.live-canvas")).toBeVisible();
  await expect(page.getByText("Profile complete", { exact: true })).toBeVisible(
    { timeout: 15000 },
  );
  await expect(page.locator(".chart-state")).toHaveText("HOLD");
  await expect(page.locator(".chart canvas.live-canvas")).toBeVisible();
  await page.getByRole("button", { name: "Run the plot" }).click();
  await expect(page.locator(".chart-state")).toHaveText("LIVE");
});

test("the live recording canvas supports pinning, snapping, zoom and smoothing", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("");
  await page.getByRole("button", { name: "Try simulator" }).click();
  await page.getByLabel("Bench is secured and ready.").check();
  await page.getByRole("button", { name: /Run profile/ }).click();
  await expect(page.getByText("● RECORDING", { exact: true })).toBeVisible({
    timeout: 15000,
  });
  const chart = page.locator(".chart");
  const canvas = page.locator(".chart canvas.live-canvas");
  await expect(canvas).toBeVisible();
  await expect(page.locator(".telemetry-rate")).toContainText(
    /\d+\.\d Hz telemetry/,
  );
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  const pointer = {
    x: box!.x + box!.width * 0.55,
    y: box!.y + box!.height * 0.5,
  };

  await page.mouse.move(pointer.x, pointer.y);
  await expect(page.locator(".canvas-chart-tooltip")).toBeVisible();
  await page.mouse.click(pointer.x, pointer.y);
  await expect(chart).toHaveAttribute("data-pinned", "true");
  await expect(page.locator(".chart-pin-shield")).toBeVisible();
  await page.mouse.move(pointer.x - 12, pointer.y + 8);
  await expect(page.locator(".chart-pointer-tooltip")).toBeVisible();
  await page.mouse.click(pointer.x - 12, pointer.y + 8);
  await expect(chart).not.toHaveAttribute("data-pinned", "true");

  await page.mouse.move(pointer.x, pointer.y);
  await page.mouse.wheel(0, -400);
  const reset = page.getByRole("button", { name: "Reset view" });
  await expect(reset).toBeVisible();
  await reset.click();
  await expect(reset).toHaveCount(0);

  const smooth = page.getByLabel("Smooth sensor traces", { exact: true });
  await expect(smooth).toHaveValue("1");
  await smooth.fill("4");
  await expect(smooth).toHaveValue("4");
  await expect(smooth).toHaveAttribute("aria-valuetext", "4 samples each side");
  await page
    .getByRole("button", { name: "STOP ALL MOTORS", exact: true })
    .first()
    .click();
  await expect(page.locator(".chart-state")).toHaveText("HOLD", {
    timeout: 15000,
  });
  expect(errors).toEqual([]);
});

test("manual sliders, the CLI tab and writing resources to the FC", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto("");
  await page.getByRole("button", { name: "Try simulator" }).click();
  const slider = page.getByLabel("Motor 1 throttle");
  await expect(slider).toBeDisabled();
  await page.getByLabel("Bench is secured and ready.").check();
  await expect(slider).toBeEnabled();
  await slider.fill("40");
  await expect(page.locator(".motor-slider output").first()).toHaveText("40%");
  await expect(
    page.getByText("Manual M1 at 40%", { exact: true }),
  ).toBeVisible();
  await expect(
    page.locator(".stat", { hasText: "Throttle" }).locator(".stat-value"),
  ).toContainText("40");
  // Rapid changes stay responsive: the slider is never locked while writing.
  await slider.press("ArrowRight");
  await slider.press("ArrowRight");
  await expect(page.locator(".motor-slider output").first()).toHaveText("42%");
  await page.getByLabel("Bench is secured and ready.").uncheck();
  await expect(page.locator(".motor-slider output").first()).toHaveText("0%");
  await page.getByRole("button", { name: "CLI", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Command console" }),
  ).toBeVisible();
  const output = page.getByLabel("CLI output");
  await expect(page.getByLabel("CLI command")).toBeDisabled();
  await page.getByRole("button", { name: "Open CLI" }).click();
  await expect(page.getByLabel("CLI command")).toBeEnabled();
  await expect(output).toContainText("Entering CLI Mode");
  await expect(
    page.getByText("Flight controller CLI is open.", { exact: false }),
  ).toBeVisible();
  await page.getByLabel("CLI command").fill("version");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(output).toContainText("version");
  await expect(output).toContainText("# Betaflight");
  await page.getByRole("button", { name: "status", exact: true }).click();
  await expect(output).toContainText("4 motors");
  await page.getByRole("button", { name: "Close CLI" }).click();
  await expect(output).toContainText("leaving CLI mode");
  await expect(page.getByRole("button", { name: "Open CLI" })).toBeVisible();
  await page.getByRole("button", { name: "Calibration", exact: true }).click();
  // Detect reads the live resource map, including any existing HX711 pins.
  await page.getByRole("button", { name: "Detect", exact: true }).click();
  await expect(page.getByText(/HX711 already assigned/)).toBeVisible();
  await expect(page.getByTestId("resource-cli")).toContainText(
    "resource HX711_SCK 1 A00",
  );
  const target = page.getByRole("combobox", {
    name: "Flight controller target",
    exact: true,
  });
  await target.fill("CLRACINGF4");
  await page.getByRole("option", { name: "CLRACINGF4", exact: true }).click();
  await page.getByRole("button", { name: "Write to FC" }).click();
  await expect(page.getByText(/Written and saved/)).toBeVisible();
  const reboot = page.getByRole("button", {
    name: "Reboot FC",
    exact: true,
  });
  await expect(reboot).toBeVisible();
  await reboot.click();
  await expect(
    page.getByRole("button", { name: "Connect FC", exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("a focused throttle slider steps with the mouse wheel", async ({
  page,
}) => {
  await page.goto("");
  await page.getByRole("button", { name: "Try simulator" }).click();
  await page.getByLabel("Bench is secured and ready.").check();
  const slider = page.getByLabel("Motor 1 throttle");
  const output = page.locator(".motor-slider output").first();
  await slider.fill("40");
  await slider.evaluate((element) => (element as HTMLInputElement).blur());
  await slider.dispatchEvent("wheel", { deltaY: -120 });
  await expect(slider).toHaveValue("40");

  const box = await slider.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.click(box!.x + box!.width * 0.25, box!.y + box!.height / 2);
  await expect
    .poll(() =>
      slider.evaluate((element) => document.activeElement === element),
    )
    .toBe(true);
  const clicked = Number(await slider.inputValue());
  await page.mouse.wheel(0, -100);
  await expect(slider).toHaveValue(String(Math.min(100, clicked + 1)));
  await expect(output).toHaveText(`${Math.min(100, clicked + 1)}%`);
  await page.mouse.wheel(0, 100);
  await expect(slider).toHaveValue(String(clicked));
  await expect(output).toHaveText(`${clicked}%`);
});
