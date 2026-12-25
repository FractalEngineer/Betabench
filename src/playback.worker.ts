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
      if (!this.callback || this.timer !== undefined) return;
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
    this.deadline = performance.now() + delayMs;
    this.callback = callback;
    this.sleep(delayMs);
  }
  private sleep(remaining: number) {
    // Round the timer down and use a yielding self-message
    // for the fractional remainder without moving the original deadline.
    const wait = Math.floor(remaining);
    if (this.coarse || wait <= 0) {
      this.queue();
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const at = performance.now();
      if (at < this.deadline) {
        this.sleep(this.deadline - at);
        return;
      }
      if (at - this.deadline >= 3) {
        if (at - this.lastLate < 120) {
          this.coarse = true;
          this.probe();
        }
        this.lastLate = at;
      }
      this.callback?.();
    }, wait);
  }
  cancel() {
    this.callback = undefined;
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
const clock = new PlaybackClock(
  (tick) => self.postMessage(tick),
  new WorkerWakeup(),
);
self.postMessage("ready");
self.onmessage = (event: MessageEvent<ClockRequest>) =>
  clock.receive(event.data);
