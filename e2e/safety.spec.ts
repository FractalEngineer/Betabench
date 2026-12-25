import { test, expect } from "@playwright/test";
import { frame, MSP } from "../src/protocol";

for (const { version, bytes, warning } of [
  { version: "2026.6.2", bytes: [26, 6, 2], warning: true },
  { version: "2026.12.1", bytes: [26, 12, 1], warning: false },
]) {
  test(`shows the USB-disconnect warning appropriately on Betaflight ${version}`, async ({
    page,
  }) => {
    const replies: Record<number, number[]> = {
      [MSP.API]: [0, 1, 47],
      [MSP.VARIANT]: [...Buffer.from("BTFL")],
      [MSP.VERSION]: [...bytes, version.length, ...Buffer.from(version)],
      [MSP.BOARD]: [...Buffer.from("CLRF")],
      5: [...Buffer.from("Dec  2 202619:16:07966f47a")],
      160: Array(12).fill(0),
      [MSP.FEATURE]: [0, 0, 0, 0],
      [MSP.MOTOR_CONFIG]: [0, 0, 208, 7, 232, 3, 4, 14, 0, 0],
      90: [1, 1, 0, 6, 0, 0, 0, 0, 0, 0],
      [MSP.BATTERY_CONFIG]: [33, 42, 35, 0, 0, 1, 1],
      [MSP.VOLTAGE_METER_CONFIG]: [1, 5, 10, 0, 110, 10, 1],
      [MSP.CURRENT_METER_CONFIG]: [1, 6, 10, 1, 144, 1, 0, 0],
      [MSP.BATTERY]: Array(11).fill(0),
      [MSP.STATUS]: Array(10).fill(0),
    };
    const responses = Object.fromEntries(
      [...Object.keys(replies).map(Number), MSP.HX_SAMPLE].map((command) => {
        const response = frame(
          command,
          Uint8Array.from(replies[command] ?? []),
        );
        response[2] = command === MSP.HX_SAMPLE ? 33 : 62;
        return [command, [...response]];
      }),
    );
    await page.addInitScript((responses) => {
      Object.defineProperty(navigator, "serial", {
        value: {
          requestPort: async () => {
            let input: ReadableStreamDefaultController<Uint8Array>;
            return {
              open: async () => {},
              close: async () => {},
              readable: new ReadableStream<Uint8Array>({
                start(controller) {
                  input = controller;
                },
              }),
              writable: new WritableStream<Uint8Array>({
                write(request) {
                  const command =
                    request[1] === 88
                      ? request[4] + 256 * request[5]
                      : request[4];
                  if (responses[command]) {
                    input.enqueue(Uint8Array.from(responses[command]));
                  }
                },
              }),
            };
          },
        },
      });
    }, responses);
    await page.goto("");
    await page.getByRole("button", { name: "Connect FC" }).click();
    await expect(
      page.getByText(`Betaflight ${version}`, { exact: false }),
    ).toBeVisible();
    await expect(
      page.getByText("Motor outputs can stay active", { exact: false }),
    ).toHaveCount(warning ? 1 : 0);
  });
}

async function start(page: import("@playwright/test").Page) {
  await page.goto("");
  await page.getByRole("button", { name: "Try simulator" }).click();
  await page.getByLabel("Bench is secured and ready.").check();
  await page.getByRole("button", { name: /Run profile/ }).click();
  await expect(page.getByText("● RECORDING", { exact: true })).toBeVisible();
}
test("hiding the page aborts an active run", async ({ page }) => {
  await start(page);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByText("Page hidden", { exact: true })).toBeVisible();
  await expect(
    page.getByText("● RECORDING", { exact: true }),
  ).not.toBeVisible();
});
test("hiding the page stops manual outputs and clears the enable gate", async ({
  page,
}) => {
  await page.goto("");
  await page.getByRole("button", { name: "Try simulator" }).click();
  const gate = page.getByLabel("Bench is secured and ready.");
  const slider = page.getByLabel("Motor 1 throttle");
  await gate.check();
  await slider.fill("50");
  await expect(page.locator(".stats")).toContainText("5.67");
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await expect(gate).not.toBeChecked();
  await expect(slider).toHaveValue("0");
  await expect(page.locator(".stats")).toContainText("0.15");
});
test("late main-thread delivery aborts rather than replaying motor commands", async ({
  page,
}) => {
  await start(page);
  await page.waitForTimeout(150);
  await page.evaluate(() => {
    const start = performance.now();
    while (performance.now() - start < 350) {
      /* simulate blocked main thread */
    }
  });
  await expect(
    page.getByText("Motor command delivery delayed more than 250 ms", {
      exact: true,
    }),
  ).toBeVisible();
});
test("timeline drag edits throttle and mobile fits within the viewport", async ({
  page,
}) => {
  await page.goto("");
  const p = await page.locator(".profile-svg .handle").first().boundingBox();
  await page.mouse.move(p!.x + p!.width / 2, p!.y + p!.height / 2);
  await page.mouse.down();
  await page.mouse.move(p!.x + p!.width / 2, p!.y - 45, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByLabel("Point 1 throttle")).not.toHaveValue("3.5");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
});
test("storage failure stops outputs and leaves an exportable in-memory run", async ({
  page,
}) => {
  await start(page);
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = function () {
      throw new DOMException("Storage full", "QuotaExceededError");
    };
  });
  await expect(page.getByText(/Result storage failed/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "JSON", exact: true }),
  ).toBeEnabled();
});
