// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/lights/effects.rs,
// changed for WebGL2/three.js: the smaller effects that move objects
import { Vector3 } from 'three';

import type { BasicEvent } from '../../core/beatmap/types';
import { gameEasing } from './game-easing';
import { GameRandom, swingStart } from './game-random';
import type { PackFloating, PackMoveEvent, PackSinMove, PackSmoothStep, Vec3 } from './pack-format';
import { deliveryTime, FrameSum, type StageClock } from './stage-clock';

export interface TimedEvent {
  seconds: number;
  value: number;
}

// The game's tween library numbers its easings in another order than the maps do
const TWEEN_EASINGS = [
  -1, 0, 4, 5, 6, 1, 2, 3, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30,
  100, 101, 102,
];
const MOVE_FIXED_DELTA = 0.02;

/** Chroma's packed colours are light events only. */
export function timedEvents(events: readonly BasicEvent[], seconds: (event: BasicEvent) => number): TimedEvent[] {
  return events
    .filter(({ value }) => value < 2_000_000_000)
    .map((event) => ({ seconds: seconds(event), value: event.value }));
}

function lastIndex(entries: readonly { seconds: number }[], seconds: number) {
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((entries[middle]?.seconds ?? Infinity) <= seconds) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/** Glides from the place of one event to the place of the next one. */
export class SmoothStep {
  private readonly single: boolean;
  private readonly easing: number;
  private readonly from = new Vector3();
  private readonly to = new Vector3();

  constructor(
    private readonly tag: PackSmoothStep,
    private readonly events: readonly TimedEvent[],
  ) {
    this.single = tag.kind === 'single';
    this.easing = TWEEN_EASINGS[tag.ease ?? 10] ?? 9;
  }

  apply(seconds: number, index: number, rest: Vector3, position: Vector3) {
    const current = lastIndex(this.events, seconds);
    const event = this.events[current];
    const next = this.events[current + 1];
    if (event === undefined || (next === undefined && current === 0)) {
      position.copy(rest);
      return;
    }
    this.place(event.value, this.from);
    if (next !== undefined) {
      const span = next.seconds - event.seconds;
      const progress = span > 0 ? Math.min((seconds - event.seconds) / span, 1) : 1;
      this.from.lerp(
        this.place(next.value, this.to),
        this.easing === -1 ? progress : gameEasing(this.easing)(progress),
      );
    }
    if (this.single) position.addVectors(rest, this.from);
    else position.copy(this.from).multiplyScalar(index);
  }

  private place(value: number, target: Vector3) {
    const { clamp = false, valueMin = 0, valueMax = 0, stepSize = 1, moveVec = [0, 1, 0], baseOffset } = this.tag;
    const clamped = clamp ? Math.min(Math.max(value, valueMin), valueMax) : value;
    target.fromArray(moveVec).multiplyScalar(stepSize * (this.single ? clamped - 4 : clamped));
    if (!this.single && baseOffset !== undefined) {
      target.x += baseOffset[0];
      target.y += baseOffset[1];
      target.z += baseOffset[2];
    }
    return target;
  }
}

interface MoveAnchor {
  seconds: number;
  from: Vector3;
  target: Vector3;
  stopStep: number;
}

/** Slides to the next of its places with every event and stops a bit before it gets there. */
export class Movement {
  private readonly first: Vector3;
  private readonly decay: number;
  private readonly rate: number;
  private readonly anchors: MoveAnchor[] = [];

  constructor({ offsets = [], speed = 1 }: PackMoveEvent, events: readonly TimedEvent[]) {
    const places = (offsets.length === 0 ? [[0, 0, 0] as Vec3] : offsets).map((place) => new Vector3(...place));
    this.first = places[0] ?? new Vector3();
    const step = MOVE_FIXED_DELTA * speed;
    this.decay = Math.max(1 - step, 0);
    this.rate = step >= 1 ? 1e6 : -Math.log(1 - step) / MOVE_FIXED_DELTA;
    let from = this.first;
    events.forEach(({ seconds }, index) => {
      const previous = this.anchors[index - 1];
      if (previous !== undefined) from = this.offsetAt(previous, seconds, true, new Vector3());
      const target = places[(index + 1) % places.length] ?? this.first;
      this.anchors.push({ seconds, from, target, stopStep: this.stopStep(from.distanceTo(target)) });
    });
  }

  addTo(position: Vector3, seconds: number) {
    const anchor = this.anchors[lastIndex(this.anchors, seconds)];
    if (anchor === undefined) position.add(this.first);
    else this.offsetAt(anchor, seconds, false, position, true);
  }

  private stopStep(distance: number) {
    if (distance * this.decay < 0.1 || this.decay <= 0) return 1;
    let step = Math.max(Math.floor(Math.log(0.1 / distance) / Math.log(this.decay)), 1);
    while (distance * this.decay ** step >= 0.1) step++;
    return step;
  }

  /** The game draws the step before the one it stores. */
  private offsetAt(
    { seconds: start, from, target, stopStep }: MoveAnchor,
    seconds: number,
    stored: boolean,
    result: Vector3,
    add = false,
  ) {
    const elapsed = Math.max(seconds - start, 0);
    const left =
      elapsed >= stopStep * MOVE_FIXED_DELTA
        ? this.decay ** (stored ? stopStep : stopStep - 1)
        : Math.exp(-this.rate * elapsed);
    if (!add) result.set(0, 0, 0);
    return result.addScaledVector(target, 1 - left).addScaledVector(from, left);
  }
}

interface SwingAnchor {
  seconds: number;
  /** Undefined while the laser rests. */
  sum?: FrameSum;
}

/** One laser of a pair that swings between two places. */
export class SinMove {
  private readonly anchors: SwingAnchor[] = [];
  private readonly side: number;
  private readonly startValue: number;

  constructor(
    private readonly tag: PackSinMove,
    events: readonly TimedEvent[],
    switchEvents: readonly TimedEvent[],
    clock: StageClock,
  ) {
    const { eventType, switchEvent = -1, pairId = 0, side = 1, startValueOffset = 0, overrideRandom = false } = tag;
    this.side = side;
    this.startValue = Math.fround(startValueOffset);
    const merged = [
      ...events.map((event) => ({ ...event, type: eventType, switchIndex: -1 })),
      ...switchEvents.map((event, switchIndex) => ({ ...event, type: switchEvent, switchIndex })),
    ].sort((a, b) => a.seconds - b.seconds || a.type - b.type);
    let fixed = overrideRandom;
    let enabled = false;
    let value = this.startValue;
    let speed = 0;
    let sum: FrameSum | undefined;
    for (const event of merged) {
      const seconds = deliveryTime(clock, event.seconds);
      if (sum !== undefined) value = Math.fround(sum.at(seconds));
      if (event.switchIndex >= 0) {
        fixed = event.switchIndex % 2 === 0;
        value = Math.fround((fixed ? 0 : swingStart(event.seconds, pairId)) + this.startValue);
        speed = Math.abs(speed);
      } else if (event.value === 0) enabled = false;
      else if (event.value > 0) {
        const start = fixed ? 0 : swingStart(event.seconds, pairId);
        enabled = true;
        value = Math.fround((side < 0 ? -start : start) + this.startValue);
        speed = event.value;
      }
      sum = enabled ? new FrameSum(clock, value, speed, seconds) : undefined;
      this.anchors.push({ seconds, sum });
    }
  }

  addTo(position: Vector3, seconds: number) {
    const value = this.anchors[lastIndex(this.anchors, seconds)]?.sum?.at(seconds) ?? this.startValue;
    const amount = Math.sin(value) * 0.5 + 0.5;
    const { startOffset: start = [0, 0, 0], endOffset: end = [0, 0, 0] } = this.tag;
    position.x += (start[0] + (end[0] - start[0]) * amount) * this.side;
    position.y += start[1] + (end[1] - start[1]) * amount;
    position.z += start[2] + (end[2] - start[2]) * amount;
  }
}

/** Drifts on slow waves. */
export class Floating {
  private readonly phases: number[];
  private readonly amplitudes: number[];
  private readonly frequencies: number[];

  constructor(
    { amp, freq, floatId = 0, ampZMaxFromX = false, posMult = [1, 1, 1] }: PackFloating,
    private readonly speed: number,
  ) {
    const random = new GameRandom(Math.imul(0x5bd1e995, floatId + 1));
    const draw = (low: number, high: number) => Math.fround(low + random.sample() * (high - low));
    this.phases = [0, 1, 2].map(() => draw(0, Math.fround(Math.PI * 2)));
    const [x, y, z] = amp;
    const amplitudes = [draw(x[0], x[1]), draw(y[0], y[1]), draw(z[0], ampZMaxFromX ? x[1] : z[1])];
    this.amplitudes = amplitudes.map((amplitude, axis) => amplitude * (posMult[axis] ?? 1));
    this.frequencies = freq.map(([low, high]) => draw(low, high));
  }

  offset(seconds: number, target: Vector3) {
    return target.set(this.wave(0, seconds), this.wave(1, seconds), this.wave(2, seconds));
  }

  private wave(axis: number, seconds: number) {
    const angle = ((this.phases[axis] ?? 0) + Math.fround(seconds / this.speed)) * (this.frequencies[axis] ?? 0);
    return Math.sin(Math.fround(angle)) * (this.amplitudes[axis] ?? 0);
  }
}
