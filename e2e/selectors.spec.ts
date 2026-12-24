import { test, expect } from "@playwright/test";

test("one editable profile dropdown selects presets and saves the exact entered name", async ({
  page,
}) => {
  await page.goto("");
  const profile = page.getByRole("combobox", {
    name: "Throttle profile",
    exact: true,
  });
  await expect(profile).toHaveValue("MiniQuadTestBench");
  await expect(
    page.getByRole("textbox", { name: "Profile name", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Throttle profile options", exact: true })
    .click();
  await page
    .getByRole("option", { name: "0 → 100 → 0 sweep", exact: true })
    .click();
  await profile.fill("My bench curve");
  await profile.press("Enter");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByText("Profile saved locally", { exact: true }),
  ).toBeVisible();
  await expect(profile).toHaveValue("My bench curve");
  await page.reload();
  await profile.fill("My bench");
  await page
    .getByRole("option", { name: "My bench curve", exact: true })
    .click();
  await expect(profile).toHaveValue("My bench curve");
  await expect(page.getByLabel("Point 2 time", { exact: true })).toHaveValue(
    "6",
  );
});

test("target search starts empty, requires selection, supports keyboard and clears stale CLI", async ({
  page,
}) => {
  await page.goto("");
  await page.getByRole("button", { name: "Calibration", exact: true }).click();
  const target = page.getByRole("combobox", {
    name: "Flight controller target",
    exact: true,
  });
  await expect(target).toHaveValue("");
  await expect(page.getByTestId("resource-cli")).toHaveCount(0);
  await expect(
    page.getByLabel("HX711 clock (SCK)", { exact: true }),
  ).toHaveCount(0);
  await target.fill("not-a-board");
  await expect(page.getByText("No matches", { exact: true })).toBeVisible();
  await target.press("Enter");
  await expect(page.getByTestId("resource-cli")).toHaveCount(0);
  await target.fill("clracing f4");
  await expect(
    page.getByRole("option", { name: "CLRACINGF4", exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId("resource-cli")).toHaveCount(0);
  await target.press("ArrowDown");
  await target.press("Enter");
  await expect(target).toHaveValue("CLRACINGF4");
  await expect(page.getByTestId("resource-cli")).toContainText(
    "resource HX711_SCK",
  );
  await target.fill("SPEEDY");
  await expect(page.getByTestId("resource-cli")).toHaveCount(0);
  await expect(
    page.getByLabel("HX711 clock (SCK)", { exact: true }),
  ).toHaveCount(0);
  await target.fill("");
  await target.press("Escape");
  await expect(target).toHaveAttribute("aria-expanded", "false");
  await page.reload();
  await page.getByRole("button", { name: "Calibration", exact: true }).click();
  await expect(target).toHaveValue("");
});

test("detect keeps the selected target and its pad dropdowns", async ({
  page,
}) => {
  await page.goto("");
  await page.getByRole("button", { name: "Try simulator" }).click();
  await page.getByRole("button", { name: "Calibration", exact: true }).click();
  const target = page.getByRole("combobox", {
    name: "Flight controller target",
    exact: true,
  });
  await target.fill("clracing f4");
  await page.getByRole("option", { name: "CLRACINGF4", exact: true }).click();
  await page.getByRole("button", { name: "Detect", exact: true }).click();
  await expect(target).toHaveValue("CLRACINGF4");
  await expect(
    page.getByRole("combobox", { name: "HX711 clock (SCK)", exact: true }),
  ).toHaveValue("HX711_SCK 1");
  await expect(
    page.getByRole("combobox", { name: "HX711 data (DOUT)", exact: true }),
  ).toHaveValue("HX711_DOUT 1");
});

test("disables selected FC resource consumers with an optional backup", async ({
  page,
}) => {
  await page.goto("");
  await page.getByRole("button", { name: "Try simulator" }).click();
  await page.getByRole("button", { name: "Calibration", exact: true }).click();
  const disable = page.getByRole("button", { name: "Apply selected" });
  await expect(disable).toBeDisabled();
  await page.getByRole("checkbox", { name: "GPS", exact: true }).check();
  await page
    .getByRole("checkbox", { name: "Accelerometer", exact: true })
    .check();
  await page
    .getByRole("checkbox", { name: "Serial task 500 Hz", exact: true })
    .check();
  await expect(page.locator(".cleanup-command")).toContainText(
    "set acc_hardware = NONE",
  );
  await expect(page.locator(".cleanup-command")).toContainText(
    "set serial_update_rate_hz = 500",
  );
  await expect(disable).toBeEnabled();
  await disable.click();
  await expect(
    page.getByText("Bench changes saved. Reboot the FC to apply."),
  ).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Backup diff all" }).click();
  expect((await download).suggestedFilename()).toMatch(/diff-all.*\.txt$/);
  await expect(
    page.getByText("Configuration backup downloaded."),
  ).toBeVisible();
});
