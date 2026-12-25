import { useEffect, useRef } from "react";

export function MotorThrottleSlider({
  motor,
  value,
  disabled,
  onChange,
}: {
  motor: number;
  value: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const stateRef = useRef({ value, disabled, onChange });
  stateRef.current = { value, disabled, onChange };

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const wheel = (event: WheelEvent) => {
      const state = stateRef.current;
      if (state.disabled || document.activeElement !== input || event.ctrlKey)
        return;
      const delta =
        Math.abs(event.deltaY) >= Math.abs(event.deltaX)
          ? event.deltaY
          : event.deltaX;
      if (!delta) return;
      const next = Math.max(
        0,
        Math.min(100, state.value + (delta < 0 ? 1 : -1)),
      );
      event.preventDefault();
      if (next !== state.value) state.onChange(next);
    };
    input.addEventListener("wheel", wheel, { passive: false });
    return () => input.removeEventListener("wheel", wheel);
  }, []);

  return (
    <label className="motor-slider">
      <span>M{motor + 1}</span>
      <input
        ref={inputRef}
        type="range"
        min="0"
        max="100"
        step="1"
        value={value}
        disabled={disabled}
        aria-label={`Motor ${motor + 1} throttle`}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <output>{value}%</output>
    </label>
  );
}
