import { expect, it } from "vitest";
import { HxClock } from "../src/hxClock";

it("preserves FC spacing under USB jitter, rollover and repeated conversions", () => {
  const clock = new HxClock();
  const tick = 0xfffff000;
  const first = clock.read(tick, 1, 4, 100, 106)!;
  expect(first).toBe(99);
  expect(clock.read(tick, 1, 9, 105, 124)).toBe(first);
  const next = clock.read((tick + 20130) >>> 0, 3, 4, 120, 147)!;
  expect(next - first).toBeCloseTo(20.13, 5);
  expect(clock.read((tick + 30200) >>> 0, 4, 5, 126, 147)! - next).toBeCloseTo(
    10.07,
    5,
  );
});

it("ignores absent and stale conversions and reanchors on FC reset", () => {
  const clock = new HxClock();
  expect(clock.read(0, 0, 0xffffffff, 0, 2)).toBeUndefined();
  expect(clock.read(400000, 80, 1, 10, 14)).toBe(11);
  expect(clock.read(400000, 80, 255, 270, 275)).toBeUndefined();
  expect(clock.read(300, 1, 2, 300, 306)).toBe(301);
  expect(clock.read(320, 2, 2, 6000, 6008)).toBe(6002);
});
