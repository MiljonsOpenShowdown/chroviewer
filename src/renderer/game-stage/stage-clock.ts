// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/lights/clock.rs and
// crates/bsr-game/src/replay/mod.rs, changed for WebGL2/three.js: the frames the game drew while it was recorded
import type { Replay } from '../../core/replay/types';

export interface StageClock {
  /** The song times of the recorded frames, ascending. Empty without a replay. */
  frames: Float32Array;
  /** Song seconds per game second. */
  speed: number;
}

export const LIVE_STAGE_CLOCK: StageClock = { frames: new Float32Array(), speed: 1 };

export function stageClockForReplay(replay: Replay | null): StageClock {
  if (replay === null) return LIVE_STAGE_CLOCK;
  const frames = Float32Array.from(replay.poses.map(({ time }) => time).filter((time) => Number.isFinite(time))).sort();
  return { frames: frames.length < 2 ? LIVE_STAGE_CLOCK.frames : frames, speed: replaySpeed(replay) };
}

/** Song seconds per game second. */
export function replaySpeed({ metadata: { songSpeed, modifiers } }: Replay) {
  if (songSpeed !== undefined && songSpeed > 0.0001) return songSpeed;
  if (modifiers.includes('SF')) return 1.5;
  if (modifiers.includes('FS')) return 1.2;
  return modifiers.includes('SS') ? 0.85 : 1;
}

/** How many of the ascending times are before `seconds`, or also at it. */
export function countFrames(frames: Float32Array, seconds: number, inclusive: boolean) {
  let low = 0;
  let high = frames.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const time = frames[middle] ?? Infinity;
    if (inclusive ? time <= seconds : time < seconds) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The game acts on an event in the first frame at or after it. */
export function deliveryTime({ frames }: StageClock, seconds: number) {
  const time = Math.fround(seconds);
  const index = countFrames(frames, time, false);
  return index > 0 ? (frames[index] ?? time) : time;
}

/** The time of the frame before an event reaches the game. */
export function frameBefore({ frames }: StageClock, seconds: number) {
  const time = Math.fround(seconds);
  const index = countFrames(frames, time, false);
  return index > 0 && index < frames.length ? (frames[index - 1] ?? time) : time;
}

/** Turns beats of a map into seconds with the 32 bit rounding of the game: a random start depends on every bit. */
export function gameBeatTimes(bpmEvents: readonly { jsonTime: number; bpm: number }[], songBpm: number) {
  const regions = [{ beat: 0, seconds: 0, bpm: Math.fround(bpmEvents[0]?.bpm ?? songBpm) }];
  const secondsAt = (region: (typeof regions)[number], beat: number) =>
    Math.fround(region.seconds + ((beat - region.beat) / region.bpm) * 60);
  for (const { jsonTime, bpm } of bpmEvents.slice(1)) {
    const beat = Math.fround(jsonTime);
    const last = regions[regions.length - 1];
    if (last !== undefined) regions.push({ beat, seconds: secondsAt(last, beat), bpm: Math.fround(bpm) });
  }
  return (jsonTime: number) => {
    const beat = Math.fround(jsonTime);
    let low = 1;
    let high = regions.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if ((regions[middle]?.beat ?? Infinity) < beat) low = middle + 1;
      else high = middle;
    }
    const region = regions[low - 1];
    return region === undefined ? 0 : secondsAt(region, beat);
  };
}

const SUM_CHECKPOINT = 64;

/** A value that the game adds to in every frame, with the rounding of its 32 bit sums. */
export class FrameSum {
  private readonly first: number;
  private readonly checkpoints: number[];

  constructor(
    private readonly clock: StageClock,
    private readonly start: number,
    private readonly rate: number,
    private readonly from: number,
  ) {
    const index = countFrames(clock.frames, from, true) - 1;
    this.first = clock.frames[index] === from ? index : -1;
    this.checkpoints = [start];
  }

  at(seconds: number) {
    const { frames } = this.clock;
    if (this.first < 0) return this.start + this.rate * (seconds - this.from);
    const last = Math.max(countFrames(frames, seconds, true) - 1, this.first);
    const wanted = Math.floor((last - this.first) / SUM_CHECKPOINT);
    let checkpoint = Math.min(wanted, this.checkpoints.length - 1);
    let value = this.checkpoints[checkpoint] ?? this.start;
    for (let index = this.first + checkpoint * SUM_CHECKPOINT + 1; index <= last; index++) {
      const elapsed = Math.fround((frames[index] ?? 0) - (frames[index - 1] ?? 0));
      value = Math.fround(value + elapsed * this.rate);
      if ((index - this.first) % SUM_CHECKPOINT === 0) {
        checkpoint++;
        if (checkpoint === this.checkpoints.length) this.checkpoints.push(value);
      }
    }
    return value + this.rate * (seconds - (frames[last] ?? 0));
  }
}
