// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/lights/chroma/mod.rs,
// changed for WebGL2/three.js: what Chroma events say about lasers and rings
import type { BasicEvent } from '../../core/beatmap/types';

export interface ChromaMotion {
  lock: boolean;
  speed?: number;
  direction?: number;
  nameFilter?: string;
  rotation?: number;
  step?: number;
  prop?: number;
  counterSpin: boolean;
  reset: boolean;
  stepMultiplier: number;
  propMultiplier: number;
  speedMultiplier: number;
}

const NO_CHROMA: ChromaMotion = {
  lock: false,
  counterSpin: false,
  reset: false,
  stepMultiplier: 1,
  propMultiplier: 1,
  speedMultiplier: 1,
};

export function chromaMotion({ customData }: BasicEvent): ChromaMotion {
  if (customData === undefined) return NO_CHROMA;
  const number = (...keys: string[]) => {
    for (const key of keys) {
      const value = customData[key];
      if (typeof value === 'number') return value;
    }
    return undefined;
  };
  const direction = number('_direction', 'direction');
  const nameFilter = customData._nameFilter ?? customData.nameFilter;
  return {
    lock: (customData._lockPosition ?? customData.lockRotation) === true,
    speed: number('_speed', 'speed', '_preciseSpeed'),
    direction: direction === undefined ? undefined : Math.round(direction),
    nameFilter: typeof nameFilter === 'string' ? nameFilter.toLowerCase() : undefined,
    rotation: number('_rotation', 'rotation'),
    step: number('_step', 'step'),
    prop: number('_prop', 'prop'),
    counterSpin: customData._counterSpin === true,
    reset: customData._reset === true,
    stepMultiplier: number('_stepMult') ?? 1,
    propMultiplier: number('_propMult') ?? 1,
    speedMultiplier: number('_speedMult') ?? 1,
  };
}
