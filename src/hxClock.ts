// The FC timestamps the HX711 readout, not the MSP reply. Its age in
// whole milliseconds brackets readout time on the browser's monotonic clock.
// Track the overlap of those bounds online, allowing for oscillator drift.
export class HxClock {
  private last?: {
    tick: number;
    sequence: number;
    at: number;
    low: number;
    high: number;
    received: number;
  };

  read(
    tick: number,
    sequence: number,
    age: number,
    requested: number,
    received: number,
  ) {
    if (!sequence || age > 250) return undefined;
    const prev = this.last;
    if (prev && prev.sequence === sequence && prev.tick === tick)
      return prev.at;

    // Unsigned subtraction handles micros() rolling over every ~72 minutes.
    const dt = prev ? ((tick - prev.tick) >>> 0) / 1000 : 0;
    const earliest = requested - age - 1;
    const latest = Math.min(received, received - age + 1);
    let low = earliest,
      high = latest;
    if (
      prev &&
      dt > 0 &&
      dt < 2000 &&
      received - prev.received < 2000 &&
      (sequence - prev.sequence) >>> 0 < 0x80000000
    ) {
      const drift = dt * 0.001;
      const lo = Math.max(low, prev.low + dt - drift);
      const hi = Math.min(high, prev.high + dt + drift);
      if (lo <= hi) {
        low = lo;
        high = hi;
      }
    }
    // Re-anchor after a reset, long pause or inconsistent clock bounds.
    const at = Math.min(
      received,
      Math.max(prev?.at ?? -Infinity, (low + high) / 2),
    );
    this.last = { tick, sequence, at, low, high, received };
    return at;
  }
}
