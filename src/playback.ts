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
  command?: Command;
  sampleAt?: number;
};
export type ClockRequest =
  | { type: "start"; profile: Profile; rate: number; depth: number }
  | { type: "ready" | "sampled" };

export interface Wakeup {
  schedule(delayMs: number, callback: () => void): void;
  cancel(): void;
}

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
  private sampleGrace = 0;
  private waiting = false;
  private available = 0;
  private stopped = false;
  constructor(
    private emit: (tick: Tick) => void,
    private wakeup?: Wakeup,
  ) {}
  receive(request: ClockRequest) {
    if (this.stopped) return;
    if (request.type === "start") {
      this.profile = request.profile;
      const points = [
        ...new Set(this.profile.points.map((p) => p.timeMs)),
      ].slice(0, -1);
      this.motors = new Grid(COMMAND_HZ, points);
      this.samples = new Grid(request.rate, points);
      this.sampleGrace = (request.depth > 1 ? 1000 : 500) / request.rate;
      this.available = request.depth;
      this.origin = performance.now();
    } else if (request.type === "ready") this.waiting = false;
    else {
      // A reply only changes the next deadline if we were out of credits.
      // Keep the existing wakeup instead of restarting it on every USB reply.
      if (this.available++ > 0) return;
    }
    this.tick();
  }
  stop() {
    this.stopped = true;
    this.wakeup?.cancel();
    clearTimeout(this.timer);
  }
  private tick = () => {
    if (this.waiting || this.stopped) return;
    this.wakeup?.cancel();
    clearTimeout(this.timer);
    const elapsed = performance.now() - this.origin;
    const end = duration(this.profile);
    if (elapsed >= end) return; // The page independently enforces the stop deadline.
    this.motors.skipThrough(elapsed - COMMAND_PERIOD);
    if (this.available) this.samples.skipThrough(elapsed - this.sampleGrace);
    const due = Math.min(
      this.motors.next,
      this.available ? this.samples.next : Infinity,
    );
    if (due >= end) return;
    if (due > elapsed + EPS) {
      if (this.wakeup) this.wakeup.schedule(due - elapsed, this.tick);
      else this.timer = setTimeout(this.tick, Math.ceil(due - elapsed));
      return;
    }
    const tick: Tick = {};
    if (this.motors.next <= elapsed + EPS) {
      const slot = this.motors.take();
      tick.command = { ...slot, ...evaluate(this.profile, slot.timeMs) };
      // Do not follow a late boundary with a burst of old grid commands.
      this.motors.skipThrough(elapsed);
    }
    if (
      this.available > 0 &&
      this.samples.next <= elapsed + EPS &&
      this.samples.next < this.motors.next - EPS
    ) {
      tick.sampleAt = this.samples.take().timeMs;
      this.available--;
    }
    this.waiting = true;
    this.emit(tick);
  };
}
