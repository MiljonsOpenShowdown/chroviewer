/** The song stands still when its time does not change for this long. */
const STILL_MS = 100;
const RATE_WINDOW_MS = 250;

/** The view gets no transport state, so the rate of the song is measured. */
export class SongRate {
  /** 0 while the song stands still, and for the step of a jump. */
  current = 0;
  /** The last rate that was measured. */
  measured = 1;
  private time = Number.NaN;
  private movedAt = 0;
  private anchor = { time: 0, at: 0 };

  measure(time: number, now: number) {
    const step = time - this.time;
    if (step === 0) {
      if (now - this.movedAt > STILL_MS) this.current = 0;
      return;
    }
    // a jump, or the first step after a stop
    if (!(step > 0 && step <= 0.5) || now - this.movedAt > STILL_MS) {
      this.current = 0;
      this.anchor = { time, at: now };
    } else {
      if (now - this.anchor.at >= RATE_WINDOW_MS) {
        const measured = (time - this.anchor.time) / ((now - this.anchor.at) / 1000);
        if (Math.abs(measured / this.measured - 1) > 0.05) this.measured = Math.min(Math.max(measured, 0.0625), 16);
        this.anchor = { time, at: now };
      }
      this.current = this.measured;
    }
    this.time = time;
    this.movedAt = now;
  }

  isMoving(now: number) {
    return now - this.movedAt <= STILL_MS;
  }
}
