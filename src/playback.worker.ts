import { PlaybackClock, type ClockRequest } from "./playback";

const clock = new PlaybackClock((tick) => self.postMessage(tick));
self.onmessage = (event: MessageEvent<ClockRequest>) =>
  clock.receive(event.data);
