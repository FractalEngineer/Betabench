import { duration, evaluate } from "./profiles";
import type { Profile } from "./types";

export const COMMAND_HZ = 100;
export const COMMAND_PERIOD = 1000 / COMMAND_HZ;
const EPS = 1e-6;
export type Command = ReturnType<typeof evaluate> & {
  timeMs: number;
  boundary: boolean;
};
export type Tick = {
  origin: number;
  command?: Command;
  sampleAt?: number;
};
export type ClockRequest =
  | { type: "start"; profile: Profile; rate: number }
  | { type: "ready" | "sampled" };

// Two absolute grids share the same origin. Every distinct pre-end profile
// point is also a slot. Advancing the index never shifts subsequent deadlines.
class Grid {
  private index = 0;
  private point = 0;
  constructor(
    private rate: number,
    private points: number[],
  ) {}
  private get regular() {
    return (this.index * 1000) / this.rate;
  }
  private get boundary() {
    return this.points[this.point] ?? Infinity;
  }
  get next() {
    return Math.min(this.regular, this.boundary);
  }
  take() {
    const boundary = Math.abs(this.boundary - this.next) <= EPS;
    const timeMs = boundary ? this.boundary : this.regular;
    if (boundary) this.point++;
    if (Math.abs(this.regular - timeMs) <= EPS) this.index++;
    return { timeMs, boundary };
  }
  skipThrough(cutoff: number) {
    while (this.regular <= cutoff + EPS && this.regular < this.boundary - EPS)
      this.index++;
  }
}

// One outstanding message until the current motor write settles. A read
// returns its own credit, so slow telemetry never blocks the command clock.
export class PlaybackClock {
  private timer?: ReturnType<typeof setTimeout>;
  private origin = 0;
  private profile!: Profile;
  private motors!: Grid;
  private samples!: Grid;
  private samplePeriod = 0;
  private waiting = false;
  private reading = false;
  private stopped = false;
  constructor(private emit: (tick: Tick) => void) {}
  receive(request: ClockRequest) {
    if (this.stopped) return;
    if (request.type === "start") {
      this.profile = request.profile;
      const points = [
        ...new Set(this.profile.points.map((p) => p.timeMs)),
      ].slice(0, -1);
      this.motors = new Grid(COMMAND_HZ, points);
      this.samples = new Grid(request.rate, points);
      this.samplePeriod = 1000 / request.rate;
      this.origin = performance.now();
    } else if (request.type === "ready") this.waiting = false;
    else this.reading = false;
    this.tick();
  }
  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }
  private tick = () => {
    if (this.waiting || this.stopped) return;
    clearTimeout(this.timer);
    const elapsed = performance.now() - this.origin;
    const end = duration(this.profile);
    if (elapsed >= end) return; // The page independently enforces the stop deadline.
    this.motors.skipThrough(elapsed - COMMAND_PERIOD);
    if (!this.reading)
      this.samples.skipThrough(elapsed - this.samplePeriod / 2);
    const due = Math.min(
      this.motors.next,
      this.reading ? Infinity : this.samples.next,
    );
    if (due >= end) return;
    if (due > elapsed + EPS) {
      this.timer = setTimeout(this.tick, Math.ceil(due - elapsed));
      return;
    }
    const tick: Tick = { origin: performance.timeOrigin + this.origin };
    if (this.motors.next <= elapsed + EPS) {
      const slot = this.motors.take();
      tick.command = { ...slot, ...evaluate(this.profile, slot.timeMs) };
      // Do not follow a late boundary with a burst of old grid commands.
      this.motors.skipThrough(elapsed);
    }
    if (
      !this.reading &&
      this.samples.next <= elapsed + EPS &&
      this.samples.next < this.motors.next - EPS
    ) {
      tick.sampleAt = this.samples.take().timeMs;
      this.reading = true;
    }
    this.waiting = true;
    this.emit(tick);
  };
}
