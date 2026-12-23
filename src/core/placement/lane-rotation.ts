// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/level/rotation.rs, changed for WebGL2/three.js
import type { Difficulty, RotationEvent } from '../beatmap/types';

/** Gives the angle of the lane in degrees for an object of the map. The own angle of a v4 object counts first. */
export function laneRotationOf({ rotationEvents }: Pick<Difficulty, 'rotationEvents'>, rotationMode: boolean) {
  const table = laneRotationTable(
    rotationMode
      ? rotationEvents
      : rotationEvents.map((event) => (event.mappingExtensions === true ? { ...event, rotation: 0 } : event)),
  );
  return ({ jsonTime, rotation }: { jsonTime: number; rotation?: number }) => rotation ?? table(jsonTime);
}

/** Gives the angle of the lane in degrees for an object on a beat of the map, as the game: positive turns right. */
export function laneRotationTable(events: readonly Pick<RotationEvent, 'jsonTime' | 'rotation'>[]) {
  // The game reads beats as 32 bit floats, so an event and an object can be on one beat only after the rounding
  const steps = events
    .map(({ jsonTime, rotation }) => ({ beat: Math.fround(jsonTime), rotation: Math.trunc(rotation) }))
    .sort((left, right) => left.beat - right.beat);
  // Only a first event to the right at beat 0 also turns the objects at beat 0
  const first = steps[0];
  const start = first !== undefined && first.beat === 0 && first.rotation > 0 ? first.rotation : 0;
  if (start !== 0) steps.shift();
  let angle = start;
  for (const step of steps) {
    angle += step.rotation;
    step.rotation = angle;
  }

  return (jsonTime: number) => {
    const beat = Math.fround(jsonTime);
    let low = 0;
    let high = steps.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if ((steps[middle]?.beat ?? Infinity) < beat) low = middle + 1;
      else high = middle;
    }
    return steps[low - 1]?.rotation ?? start;
  };
}

/** Turns a vector of the game about the player. */
export function turnWithLane<T extends { x: number; z: number }>(vector: T, degrees: number): T {
  const cos = Math.cos((degrees * Math.PI) / 180);
  const sin = Math.sin((degrees * Math.PI) / 180);
  return { ...vector, x: vector.x * cos + vector.z * sin, z: vector.z * cos - vector.x * sin };
}
