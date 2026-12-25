import { PlaybackClock, type ClockRequest, type Wakeup } from "./playback";

// Some Windows sessions switch to ~15.6 ms timer resolution mid-run.
// After repeated oversleeps use one self-message at a time to check the
// absolute deadline, yielding to incoming messages between checks. Probe
// separately so a slow test timer cannot cost another command.
class WorkerWakeup implements Wakeup {
  private channel = new MessageChannel();
  private queued = false;
  private callback?: () => void;
  private deadline = 0;
  private lastLate = -Infinity;
  private coarse = false;
  private probe() {
    const start = performance.now();
    setTimeout(() => {
      if (performance.now() - start < 8) {
        this.coarse = false;
        this.lastLate = -Infinity;
      } else setTimeout(() => this.probe(), 250);
    }, 4);
  }
  private timer?: ReturnType<typeof setTimeout>;
  constructor() {
    this.channel.port1.onmessage = () => {
      this.queued = false;
      if (!this.callback) return;
      if (performance.now() < this.deadline) this.queue();
      else this.callback();
    };
  }
  private queue() {
    if (this.queued) return;
    this.queued = true;
    this.channel.port2.postMessage(0);
  }
  schedule(delayMs: number, callback: () => void) {
    const now = performance.now();
    this.deadline = now + delayMs;
    if (this.coarse) {
      this.callback = callback;
      this.queue();
      return;
    }
    this.timer = setTimeout(() => {
      const at = performance.now();
      if (at - this.deadline >= 5) {
        if (at - this.lastLate < 120) {
          this.coarse = true;
          this.probe();
        }
        this.lastLate = at;
      }
      callback();
    }, Math.ceil(delayMs));
  }
  cancel() {
    this.callback = undefined;
    clearTimeout(this.timer);
  }
}
const clock = new PlaybackClock(
  (tick) => self.postMessage(tick),
  new WorkerWakeup(),
);
self.postMessage("ready");
self.onmessage = (event: MessageEvent<ClockRequest>) =>
  clock.receive(event.data);
