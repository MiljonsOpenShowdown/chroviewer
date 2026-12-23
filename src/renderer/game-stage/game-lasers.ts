// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/lights/lasers.rs, changed for WebGL2/three.js
import type { BasicEvent } from '../../core/beatmap/types';
import { chromaMotion } from './chroma-motion';
import { laserRandom } from './game-random';
import type { PackLaserRotation } from './pack-format';
import { deliveryTime, FrameSum, type StageClock } from './stage-clock';

export interface LaserEvents {
  forType: (eventType: number) => readonly BasicEvent[];
  seconds: (event: BasicEvent) => number;
  clock: StageClock;
  /** Whether the map has Chroma events, which change the order of the draws. */
  chroma: boolean;
}

interface LaserAnchor {
  seconds: number;
  angle: number;
  speed: number;
  /** Null while the laser stands still. */
  sum: FrameSum | null;
}

export interface LaserSpin {
  anchors: LaserAnchor[];
  startAngle: number;
  /** From here on a single laser turns from its start rotation. */
  firstReset: number;
}

export function laserAngle({ anchors, startAngle }: LaserSpin, seconds: number) {
  let low = 0;
  let high = anchors.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((anchors[middle]?.seconds ?? Infinity) <= seconds) low = middle + 1;
    else high = middle;
  }
  const anchor = anchors[low - 1];
  return anchor === undefined ? startAngle : anchorAngle(anchor, seconds);
}

function anchorAngle({ seconds: from, angle, speed, sum }: LaserAnchor, seconds: number) {
  return Math.fround(sum === null ? angle + speed * (seconds - from) : sum.at(seconds));
}

/** Chroma's direction: 0 turns the left lasers back and the right ones forward, 1 the reverse. */
function pinnedDirection(direction: number | undefined, left: boolean) {
  if (direction === 0) return left ? -1 : 1;
  if (direction === 1) return left ? 1 : -1;
  return undefined;
}

export function singleLaserSpin(laser: PackLaserRotation, events: LaserEvents): LaserSpin {
  const anchors: LaserAnchor[] = [];
  let firstReset = Infinity;
  const delivered = events
    .forType(laser.eventType)
    .map((event) => ({ event, seconds: deliveryTime(events.clock, events.seconds(event)) }))
    .sort((a, b) => a.seconds - b.seconds);
  for (const { event, seconds } of delivered) {
    if (event.value < 0) continue;
    const random = laserRandom(laser.rotId, seconds);
    const previous = anchors[anchors.length - 1];
    const chroma = events.chroma ? chromaMotion(event) : undefined;
    let angle = 0;
    let speed = 0;
    if (chroma !== undefined) {
      const direction = pinnedDirection(chroma.direction, laser.eventType === 12) ?? (random.sample() > 0.5 ? 1 : -1);
      if (event.value > 0) speed = Math.fround((chroma.speed ?? event.value) * 20 * direction);
      if (chroma.lock) angle = previous === undefined ? 0 : anchorAngle(previous, seconds);
      else if (event.value > 0) angle = Math.fround(random.sample() * 180);
    } else if (event.value > 0) {
      angle = Math.fround(random.sample() * 180);
      const direction = random.sample() < 0.5 ? 1 : -1;
      speed = Math.fround(event.value * laser.speedMult * 20 * direction);
    }
    if (chroma?.lock !== true) firstReset = Math.min(firstReset, seconds);
    anchors.push({ seconds, angle, speed, sum: null });
  }
  return { anchors, startAngle: 0, firstReset };
}

/** One side of a pair. Both sides follow the draws of the events of either side and of the switch type. */
export function pairLaserSpin(
  laser: PackLaserRotation,
  pair: NonNullable<PackLaserRotation['pair']>,
  pairTypes: Iterable<number>,
  events: LaserEvents,
  effectDepth: (seconds: number) => number,
): LaserSpin {
  const { clock } = events;
  const list = (type: number, switches: boolean) =>
    events.forType(type).map((event, index) => {
      const raw = events.seconds(event);
      return { event, type, switches, index, raw, seconds: deliveryTime(clock, raw) };
    });
  const merged = [...pairTypes].flatMap((type) => list(type, false));
  if (pair.switchEvent >= 0) merged.push(...list(pair.switchEvent, true));
  merged.sort((a, b) => a.raw - b.raw || a.type - b.type);

  const side = laser.randomSign === -1 ? -1 : 1;
  const anchors: LaserAnchor[] = [];
  let fixed = pair.overrideRandom;
  let speed = 0;
  let enabled = false;
  let frame = Number.NaN;
  let drawnDirection = 1;
  let drawnStart = 0;
  for (const { event, type, switches, index, seconds } of merged) {
    if (switches) fixed = index % 2 === 0;
    if (seconds !== frame) {
      frame = seconds;
      if (fixed) {
        drawnDirection = 1;
        drawnStart = pair.useZOffset ? Math.fround(effectDepth(seconds) * pair.zOffsetScale) : 0;
      } else {
        const random = laserRandom(laser.rotId, seconds);
        drawnDirection = random.sample() < 0.5 ? 1 : -1;
        drawnStart = random.sample() * 360;
      }
    }
    if (!switches && (type !== laser.eventType || event.value < 0)) continue;
    let angle = Math.fround(side * drawnStart + laser.startAngle);
    if (switches) speed = side * Math.abs(speed);
    else {
      const chroma = events.chroma ? chromaMotion(event) : undefined;
      enabled = event.value > 0;
      if (enabled) {
        const direction = pinnedDirection(chroma?.direction, side > 0) ?? side * drawnDirection;
        speed = Math.fround((chroma?.speed ?? event.value) * 20 * direction);
      } else angle = laser.startAngle;
      if (chroma?.lock === true) {
        const previous = anchors[anchors.length - 1];
        angle = previous === undefined ? laser.startAngle : anchorAngle(previous, seconds);
      }
    }
    const turning = enabled && speed !== 0;
    anchors.push({
      seconds,
      angle,
      speed: turning ? speed : 0,
      sum: turning ? new FrameSum(clock, angle, speed, seconds) : null,
    });
  }
  return { anchors, startAngle: laser.startAngle, firstReset: -Infinity };
}
