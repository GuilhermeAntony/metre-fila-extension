// One deadline at a time; alarms in the worker recover from browser suspension.
const MAX_TIMER_MS = 2 ** 31 - 1;

export class PollTimer {
  constructor(onDue, { timers = globalThis, now = Date.now } = {}) {
    this.onDue = onDue;
    this.timers = timers;
    this.now = now;
    this.timer = null;
    this.generation = 0;
  }

  schedule(at) {
    this.generation++;
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
    if (at === null) return;
    const generation = this.generation;
    const arm = () => {
      this.timer = this.timers.setTimeout(() => {
        if (generation !== this.generation) return;
        this.timer = null;
        // Long Retry-After deadlines must not overflow into an immediate retry.
        if (this.now() < at) arm();
        else this.onDue();
      }, Math.min(MAX_TIMER_MS, Math.max(0, at - this.now())));
    };
    arm();
  }
}
